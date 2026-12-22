/** Real entry consumer; disposable browser storage, native bridge, transport, DOM and clock. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {initializeBrowserEntry, initializeContentEntry, PairingRefusal, showEntryRefusal} from '../src/lib/zeroos/browserProof';
class Element {
 textContent='';style={};children:Element[]=[];attrs:Record<string,string>={};onclick?:()=>void;removed=false;
 constructor(readonly tag:string){}
 setAttribute(k:string,v:string){this.attrs[k]=v;}
 append(...nodes:Element[]){this.children.push(...nodes);}
 querySelector(tag:string){return this.children.find(e=>e.tag===tag);}
 focusCount=0;focus(){this.focusCount++;} remove(){this.removed=true;}
}
// Exercise the web signing path on the real admin origin without persisting a key.
function memoryDatabase(bound:string[]){
 let row:{sessionId?:string}|undefined;
 function read<T>(result:T){
  const req:{result:T;onsuccess?:()=>void}={result};
  queueMicrotask(()=>req.onsuccess?.());
  return req;
 }
 const db={close(){},transaction(){
  const tx:{oncomplete?:()=>void;objectStore:()=>unknown}={objectStore:()=>({
   get:()=>read(row),
   put:(value:{sessionId?:string})=>{
    row=value;
    if(value.sessionId)bound.push(value.sessionId);
    queueMicrotask(()=>tx.oncomplete?.());
   }
  })};
  return tx;
 }};
 return {databases:async()=>row?[{name:'zeroos-browser-proof-v1'}]:[],open:()=>read(db)};
}
async function fixture(pending:number,cancel:boolean|number=false,servicesOnly=false,start=false,startResponse?:Response,content=false){
 const names=['window','document','location','webkit','indexedDB','fetch','setTimeout','performance'] as const;
 const descriptors=names.map(n=>[n,Object.getOwnPropertyDescriptor(globalThis,n)] as const);
 const panels:Element[]=[],calls:string[]=[],bound:string[]=[];let now=1000,complete=0;
 const previousNow=Date.now;Date.now=()=>now;
 const values={performance:{now:()=>now},window:{takeZeroOSEntry:()=>({entry:'e'.repeat(43),start})},location:{origin:content?'http://127.0.0.1:8090':'http://127.0.0.1:8080'},
  indexedDB:memoryDatabase(bound),
  document:{createElement:(tag:string)=>new Element(tag),body:{append:(p:Element)=>panels.push(p)}},
  webkit:{messageHandlers:{zer0PairingKey:{postMessage:async(p:{action:string;sessionId?:string})=>{
   assert.ok(content,'admin must use browser storage');
   if(p.action==='state')return bound.length?{publicKey:'p'.repeat(87),sessionId:bound[0]}:null;
   if(p.action==='prepare')return {publicKey:'p'.repeat(87)};if(p.action==='sign')return {signature:'s'.repeat(86)};if(p.action==='bind')bound.push(p.sessionId!);return {};}}}},
  fetch:async(input:RequestInfo|URL)=>{const endpoint=new URL(input instanceof Request?input.url:String(input)).pathname;calls.push(endpoint);
   if(endpoint==='/identity/context')return bound.length?Response.json({data:{status:'ready'}}):Response.json({},{status:401});
   if(endpoint==='/identity/content/entry')return Response.json({reservation:'r'.repeat(43),pairable:true,intent:'i'.repeat(43),intentExpiresAt:60000,expiresAt:60000});
   if(endpoint==='/identity/entry')return Response.json({reservation:'r'.repeat(43),...(servicesOnly?{startup:'manual-services'}:{})});
   if(endpoint==='/identity/entry/complete')return ++complete<=pending?Response.json({status:'pending',id:'i'.repeat(43),expiresAt:60000},{status:202}):Response.json({sessionId:'s_abcdefghijkl'});
   if(endpoint==='/lifecycle/start'&&startResponse)return startResponse;
   return Response.json({});},
  setTimeout:(fn:()=>void,ms:number)=>{now+=ms;if(cancel===true||complete===cancel)panels.at(-1)?.querySelector('button')?.onclick?.();queueMicrotask(fn);return 1;}};
 for(const name of names)Object.defineProperty(globalThis,name,{configurable:true,writable:true,value:values[name]});
 try{if(pending===Infinity)await assert.rejects(initializeBrowserEntry(),/expired/);else if(cancel)await assert.rejects(initializeBrowserEntry(),/cancelled/);else if(content)await initializeContentEntry();else await initializeBrowserEntry();return {panels,calls,bound};}
 finally{Date.now=previousNow;for(const [name,descriptor]of descriptors){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else Reflect.deleteProperty(globalThis,name);}}
}
test('remembered approval during controller polling shows Connecting, never a pairing code',async()=>{
 const f=await fixture(2);assert.equal(f.panels.length,1);assert.equal(f.panels[0].querySelector('h2')?.textContent,'Connecting to zeroOS');
 assert.equal(f.panels[0].querySelector('strong'),undefined);assert.ok(f.panels.every(p=>p.removed));assert.deepEqual(f.bound,['s_abcdefghijkl']);
});
test('slow local admin unlock waits in the same dialog without asking to compare a code',async()=>{
 const f=await fixture(5);assert.equal(f.panels.length,1);
 const [panel]=f.panels;
 assert.equal(panel.querySelector('h2')?.textContent,'Waiting for approval');
 assert.equal(panel.attrs['aria-label'],'Waiting for approval');
 assert.equal(panel.attrs['aria-live'],'polite');
 assert.equal(panel.querySelector('p')?.textContent,'Approve the zeroOS admin sign-in on this Mac.');
 assert.equal(panel.querySelector('strong'),undefined);
 assert.equal(panel.querySelector('button')?.textContent,'Cancel connection');
 assert.equal(panel.querySelector('button')?.focusCount,1);
 assert.ok(panel.removed);assert.deepEqual(f.bound,['s_abcdefghijkl']);
});
test('first ZER0 approval has no comparison code and confirms access before returning',async()=>{
 const f=await fixture(5,false,false,false,undefined,true);
 assert.equal(f.panels.length,1);
 const [panel]=f.panels;
 assert.equal(panel.querySelector('h2')?.textContent,'Waiting for approval');
 assert.equal(panel.querySelector('p')?.textContent,'Approve the ZER0 connection on this Mac.');
 assert.equal(panel.querySelector('strong'),undefined);
 assert.ok(panel.removed);assert.deepEqual(f.bound,['s_abcdefghijkl']);
 assert.equal(f.calls.at(-1),'/identity/context');
});
test('late cancellation closes the approval dialog once without binding or starting',async()=>{
 const f=await fixture(5,4,false,true);
 assert.equal(f.calls.filter(c=>c==='/identity/entry/complete').length,4);
 assert.equal(f.calls.filter(c=>c==='/identity/entry/cancel').length,1);
 assert.equal(f.calls.includes('/lifecycle/start'),false);assert.deepEqual(f.bound,[]);
 assert.ok(f.panels.every(p=>p.removed&&!p.querySelector('strong')));
});
test('expired local approval closes the dialog without binding or starting',async()=>{
 const f=await fixture(Infinity,false,false,true);
 assert.equal(f.panels.length,1);assert.ok(f.panels[0].removed);assert.deepEqual(f.bound,[]);
 assert.equal(f.calls.includes('/lifecycle/start'),false);
});
test('neutral pending entry can be cancelled without binding a session or retrying the operation',async()=>{
 const f=await fixture(5,true);assert.deepEqual(f.bound,[]);assert.equal(f.calls.filter(c=>c==='/identity/entry/cancel').length,1);assert.equal(f.calls.filter(c=>c==='/identity/entry/complete').length,1);assert.ok(f.panels.every(p=>p.removed));
});

test('selected preview entry binds the session but never sends automatic model Start',async()=>{const f=await fixture(0,false,true,true);assert.deepEqual(f.bound,['s_abcdefghijkl']);assert.equal(f.calls.includes('/lifecycle/start'),false,'preview entry must not automatically start models');});

test('ordinary trusted entry preserves requested automatic Start',async()=>{const f=await fixture(0,false,false,true);assert.equal(f.calls.filter(p=>p==='/lifecycle/start').length,1);});


test('owned OFF Open with a non-admin session mounts the waiting screen without retrying Start',async()=>{
 const denied=Response.json({code:'ZEROOS-IDENTITY-CONTENT',error:{message:'Local Admin authority is required.'}},{status:403});
 const f=await fixture(0,false,false,true,denied);
 assert.deepEqual(f.bound,['s_abcdefghijkl']);
 assert.equal(f.calls.filter(endpoint=>endpoint==='/lifecycle/start').length,1);
});

test('other Start refusals retain the existing unconfirmed-entry path',async()=>{
 for(const body of [{code:'other'}, {code:'ZEROOS-IDENTITY-CONTENT',error:{message:'Other refusal'}}])
  await assert.rejects(fixture(0,false,false,true,Response.json(body,{status:403})),/Start was refused/);
});

test('admin entry interrupted after handoff consumption directs the user to the app without a reload-only Retry',()=>{
 const prior=Object.getOwnPropertyDescriptor(globalThis,'document');
 const panels:Element[]=[];
 try{
  Object.defineProperty(globalThis,'document',{configurable:true,value:{
   createElement:(tag:string)=>new Element(tag),body:{append:(panel:Element)=>panels.push(panel)}
  }});
  for(const failure of [new PairingRefusal('Pairing cancelled.'),new PairingRefusal('Pairing expired.'),new Error('untrusted')]){
   showEntryRefusal(false,failure);
   const panel=panels.at(-1)!;
   assert.equal(panel.querySelector('button'),undefined,'the consumed fragment cannot be retried by reloading');
   assert.equal(panel.querySelector('strong'),undefined);
   assert.equal(panel.attrs.role,'alert');
   assert.equal(panel.attrs['aria-modal'],undefined);
   assert.match(panel.querySelector('p')!.textContent,/zeroOS app.*Open zeroOS/);
   for(const child of panel.children)assert.doesNotMatch(child.textContent,/pair|reconnect|retry|code|untrusted/i);
  }
 }finally{
  if(prior)Object.defineProperty(globalThis,'document',prior);else Reflect.deleteProperty(globalThis,'document');
 }
});

test('only ZER0 connection failures constrain the message and center the actions on short and wide windows',()=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'document');
 const priorLocation=Object.getOwnPropertyDescriptor(globalThis,'location');
 const panels:Element[]=[];
 try {
  Object.defineProperty(globalThis,'document',{configurable:true,value:{
   createElement:(tag:string)=>new Element(tag),body:{append:(panel:Element)=>panels.push(panel)}
  }});
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:'http://127.0.0.1:8090'}});
  showEntryRefusal(true,new PairingRefusal('untrusted','old-key'));
  const panel=panels[0];
  const style=panel.style as Partial<CSSStyleDeclaration>;
  assert.equal(style.justifyItems,'center','actions must not stretch across the grid column');
  assert.equal(style.gridTemplateColumns,'min(100%, 30rem)');
  assert.equal(style.overflow,'auto');
  assert.equal(style.alignContent,'safe center');
  assert.equal(panel.querySelector('button')?.textContent,'Retry');
  assert.equal(panel.attrs['aria-label'],'ZER0 connection');
  showEntryRefusal(false,new Error('untrusted'));
  assert.equal(panel.removed,true);
  assert.equal(panels[1].attrs['aria-label'],'zeroOS connection');
  assert.equal((panels[1].style as Partial<CSSStyleDeclaration>).gridTemplateColumns,undefined);
 } finally {
  if(original)Object.defineProperty(globalThis,'document',original);else Reflect.deleteProperty(globalThis,'document');
  if(priorLocation)Object.defineProperty(globalThis,'location',priorLocation);else Reflect.deleteProperty(globalThis,'location');
 }
});

test('fresh store or ended key puts setup first without focusing an action, while outages keep Retry',()=>{
 const saved=['document','location','webkit'].map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)] as const);
 const panels:Element[]=[],messages:string[]=[];
 try{
  Object.defineProperty(globalThis,'document',{configurable:true,value:{
   createElement:(tag:string)=>new Element(tag),body:{append:(panel:Element)=>panels.push(panel)}
  }});
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:'http://127.0.0.1:8090',reload:()=>messages.push('reload')}});
  Object.defineProperty(globalThis,'webkit',{configurable:true,value:{messageHandlers:{zer0Menu:{postMessage:(m:string)=>messages.push(m)}}}});
  for(const reason of ['key-unknown','pairing-ended','old-key','unavailable','pairings-full','not-approved','expired'] as const){
   showEntryRefusal(true,new PairingRefusal('fixture',reason));
   const panel=panels.at(-1)!;
   const buttons=panel.children.filter(c=>c.tag==='button');
   const mismatch=reason==='key-unknown'||reason==='pairing-ended';
   assert.deepEqual(buttons.map(b=>b.textContent),mismatch?['Set up new pairing','Retry']:['Retry'],reason);
   assert.equal(buttons.reduce((total,b)=>total+b.focusCount,0),mismatch?0:1,reason);
   assert.equal(panel.querySelector('h2')!.focusCount,mismatch?1:0);
   assert.deepEqual(messages,[],'showing a refusal cannot start setup or reload');
   buttons.at(-1)!.onclick!();
   assert.deepEqual(messages.splice(0),['reload']);
   if(mismatch){
    buttons[0].onclick!();
    assert.deepEqual(messages.splice(0),['set-up-new-pairing']);
   }
  }
 }finally{
  for(const [name,value] of saved){
   if(value)Object.defineProperty(globalThis,name,value);
   else Reflect.deleteProperty(globalThis,name);
  }
 }
});
