import React from 'react';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {PersonalImagine} from '../personal/ui/personalImagine';
import {ImagineConversationController,type ImagineSnapshot} from '../personal/ui/personalImagineClient';

const image='00000000-0000-4000-8000-000000000003';
function render(transcript:boolean, patch:Partial<ImagineSnapshot> = {}) {
 const state:ImagineSnapshot={workspace:{schemaVersion:9,access:'user',revision:1,savedAt:1,currentId:transcript?'chat':'',conversations:transcript?[{
  personalKind:'imagine',id:'chat',title:'A white dragon',createdAt:1,updatedAt:2,messages:[
   {id:'user',role:'user',content:'A white dragon',createdAt:1},
   {id:'assistant',role:'assistant',content:'The image is ready.',createdAt:2,personalImageId:image}
  ]}]:[]},gallery:{canGenerate:true,images:[]},selected:transcript?'chat':null,selectionVersion:0,draft:'',busy:false,generating:false,status:'',images:{[image]:'blob:synthetic-current'}};
 Object.assign(state,patch);
 const controller={snapshot:()=>state,subscribe:()=>()=>{},allowsActions:()=>true,imageSource:(id:string)=>state.images[id]} as unknown as ImagineConversationController;
 return renderToStaticMarkup(<PersonalImagine controller={controller}/>);
}
test('Personal Imagine uses the shared centered landing and existing sidebar New chat',()=>{
 const html=render(false);
 assert.ok(html.includes('zero-chat-layout')&&html.includes('data-empty="true"'));
 assert.doesNotMatch(html,/>New image chat</,'one normal sidebar New chat owns creation');
 assert.match(html,/Any new ideas to explore\?/);
 assert.match(html,/placeholder="Describe the image you want to create..."/);
});
test('Personal image turns share the Studio thumbnail and reply action presentation',()=>{
 const html=render(true);
 assert.match(html,/aria-label="Open generated image"/);
 assert.match(html,/zero-chat-image__bitmap/);
 assert.match(html,/aria-label="Copy answer"/);
 assert.match(html,/aria-label="Assistant actions"/);
 assert.match(html,/>image</);
 assert.ok(html.indexOf('zero-chat-composer')>html.indexOf('Imagine conversation transcript'));
});


test('image actions refuse stale grant custody and hidden or disposed Blob sources',async()=>{
 const bytes=new Uint8Array(33),header=new DataView(bytes.buffer);
 for(const [offset,value] of [[0,0x89504e47],[4,0x0d0a1a0a],[8,13],[12,0x49484452],[16,512],[20,512]])header.setUint32(offset,value);
 const info={id:image,prompt:'Synthetic image',createdAt:1,width:512 as const,height:512 as const,sizeBytes:bytes.length};
 const workspace={schemaVersion:9,access:'user',revision:1,savedAt:1,currentId:'chat',conversations:[{
  id:'chat',personalKind:'imagine',title:'Synthetic',createdAt:1,updatedAt:1,messages:[
   {id:'answer',role:'assistant',content:'Image created.',createdAt:1,personalImageId:image}
  ]
 }]};
 let admitted=true;
 const controller=new ImagineConversationController({
  read:async(path:string)=>path==='/imagine/conversations'?{workspace}:path==='/imagine'?{images:[info],canGenerate:true}:{...info,mediaType:'image/png',contentBase64:Buffer.from(bytes).toString('base64')},
  write:async()=>assert.fail('presentation actions cannot mutate storage'),
 },()=>admitted,error=>assert.fail(String(error)));
 await controller.refresh();controller.select('chat');controller.setVisible(true);
 await published(controller,()=>!!controller.snapshot().images[image],'chat preview before custody changes');
 assert.match(controller.imageSource(image)!,/^blob:/);
 admitted=false;
 assert.equal(controller.allowsActions(),false);
 assert.equal(controller.imageSource(image),undefined,'a stale action cannot reuse a still-retiring view URL');
 admitted=true;controller.setVisible(false);
 assert.equal(controller.imageSource(image),undefined);
 assert.deepEqual(controller.snapshot().images,{});
 controller.dispose();assert.equal(controller.allowsActions(),false);
});

/** Waits for the controller to publish a state where ready() holds, instead of a fixed setImmediate budget that
 * can run out before the preview read settles and then let the following assertions run against an unsettled
 * state. Fails loudly after ~5 s instead of hanging; the listener and timer are removed on both paths. */
function published(c:ImagineConversationController,ready:()=>boolean,label:string){
 if(ready())return Promise.resolve();
 return new Promise<void>((resolve,reject)=>{
  const timer=setTimeout(()=>{off();reject(Error('Never published: '+label));},5000);
  const off=c.subscribe(()=>{if(ready()){clearTimeout(timer);off();resolve();}});
 });
}
test('selecting the current image chat preserves previews and does not repeat reads',async()=>{
 const bytes=Buffer.alloc(33);for(const [offset,value] of [[0,0x89504e47],[4,0x0d0a1a0a],[8,13],[12,0x49484452],[16,512],[20,512]])bytes.writeUInt32BE(value,offset);
 const info={id:image,prompt:'Synthetic',createdAt:1,width:512 as const,height:512 as const,sizeBytes:33};
 const workspace={schemaVersion:9,access:'user',revision:1,savedAt:1,currentId:'chat',conversations:[{id:'chat',personalKind:'imagine',title:'Synthetic',createdAt:1,updatedAt:1,messages:[{id:'answer',role:'assistant',content:'Image ready',createdAt:1,personalImageId:image}]}]};
 let reads=0;const controller=new ImagineConversationController({read:async path=>path==='/imagine/conversations'?{workspace}:path==='/imagine'?{images:[info],canGenerate:true}:(reads++,{...info,mediaType:'image/png',contentBase64:bytes.toString('base64')}),write:async()=>assert.fail('no writes')},()=>true,e=>assert.fail(String(e)));
 try{await controller.refresh();controller.select('chat');controller.setVisible(true);await published(controller,()=>!!controller.imageSource(image),'chat preview after first select');const source=controller.imageSource(image);assert.ok(source);const navigation=controller.snapshot().selectionVersion;controller.select('chat');assert.equal(controller.snapshot().selectionVersion,navigation+1,'reselect still exits the legacy gallery');assert.equal(controller.imageSource(image),source);assert.equal(reads,1);controller.select(null);controller.select('chat');await published(controller,()=>!!controller.imageSource(image),'chat preview after returning');assert.equal(reads,1,'return within same visible grant reuses validated bytes');}finally{controller.dispose();}
});

test('pending image bytes are loading, not a failed preview',()=>{
 const html=render(true,{images:{}});
 assert.match(html,/Loading image/);
 assert.doesNotMatch(html,/Image preview is unavailable/);
});

const refusal='The Mac cannot safely load the image model right now. Try again later, or ask your Admin to check available resources.';
const pendingWorkspace:ImagineSnapshot['workspace']={schemaVersion:9,access:'user',revision:1,savedAt:1,currentId:'chat',conversations:[{
 personalKind:'imagine',id:'chat',title:'A white dragon',createdAt:1,updatedAt:1,messages:[{id:'user',role:'user',content:'A white dragon',createdAt:1}]
}]};
test('an unanswered image failure is one composer outcome with the saved-turn retry available',()=>{
 const html=render(true,{workspace:pendingWorkspace,status:refusal});
 assert.equal(html.split(refusal).length-1,1);
 const transcriptEnd=html.indexOf('zero-chat-composer-slot');
 assert.ok(html.indexOf(refusal)>transcriptEnd,'operation feedback uses the same stable composer slot as the Mac interface');
 assert.doesNotMatch(html,/zero-chat-assistant-message[^>]*text-fail/,'unscoped operation failure is not presented as a saved answer from the currently selected chat');
 assert.doesNotMatch(html,/This request has no confirmed image yet/,'do not compete with the actual failure explanation');
 assert.match(html,/Retry image request/);
});
test('Imagine keeps legacy image access and refresh in a menu, not a permanent composer footer',()=>{
 const html=render(false,{gallery:{canGenerate:true,images:[{id:image,prompt:'Legacy image',createdAt:1,width:512,height:512,sizeBytes:33}]}});
 assert.match(html,/aria-label="Imagine options"/);
 assert.doesNotMatch(html,/>Other saved images<|>Refresh</,'menu items are not laid out as an always-visible second toolbar');
});
test('confirmed image success does not add a persistent Image saved banner',()=>{
 const html=render(true,{status:'Image saved.'});
 assert.doesNotMatch(html,/Image saved\./);
});

for(const state of ['archived','deleted'] as const)test(`Imagine keeps a failed ${state} Restore visible without an editable composer`,()=>{
 const workspace=structuredClone(pendingWorkspace!);workspace.conversations[0].state=state;
 const html=render(true,{workspace,status:'Refresh this conversation before creating another image.'});
 assert.match(html,/Refresh this conversation before creating another image\./);
 assert.doesNotMatch(html,/aria-label="Image message"/);
});

test('shared composer sizing preserves wrapped, multiline and capped input behavior',async()=>{
 const {layoutComposerInput}=await import('../src/components/zeroos/presentation/composerLayout');
 const old=Object.getOwnPropertyDescriptor(globalThis,'window');
 try {
  Object.defineProperty(globalThis,'window',{configurable:true,value:{innerWidth:1280,innerHeight:900}});
  const input={value:'Short',style:{height:'100px',overflowY:'auto',width:''},scrollHeight:36,parentElement:null};
  assert.equal(layoutComposerInput(input as never),false);assert.equal(input.style.height,'36px');assert.equal(input.style.overflowY,'hidden');
  input.value='A long prompt '.repeat(10);input.scrollHeight=72;layoutComposerInput(input as never);assert.equal(input.style.height,'72px');
  input.value='Line 1\nLine 2';input.scrollHeight=900;layoutComposerInput(input as never);assert.equal(input.style.height,'254px');assert.equal(input.style.overflowY,'auto');
  layoutComposerInput(input as never,true,40);assert.equal(input.style.height,'214px');
  (window as unknown as {innerWidth:number;innerHeight:number}).innerWidth=390;
  (window as unknown as {innerWidth:number;innerHeight:number}).innerHeight=400;
  input.value='Wrapped input';input.scrollHeight=56;input.parentElement={clientWidth:300,children:[input,{offsetWidth:32},{offsetWidth:32}]} as never;
  assert.equal(layoutComposerInput(input as never),true);assert.equal(input.style.height,'56px');assert.equal(input.style.width,'');
 } finally {if(old)Object.defineProperty(globalThis,'window',old);else Reflect.deleteProperty(globalThis,'window');}
});

test('visible image operation feedback never hides global sign-in, network or grant failures',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {PersonalRequestError}=await import('./personalClient');
 const main=await readFile(new URL('../personal/main.ts',import.meta.url),'utf8');
 const {transform}=await import('esbuild');
 const source=main.slice(main.indexOf('function featureFailure('),main.indexOf('async function action('));
 const compiled=await transform(source,{loader:'ts',format:'cjs'});
 for(const [kind,signedIn,inline,expected] of [
  ['operation',true,true,['message:imagine']],['operation',true,false,['message']],['operation',false,true,['clear','message']],
  ['transport',true,true,['conceal','unreachable:true','message']],['malformed',true,true,['conceal','unreachable:false','message']],
  ['uncertain',true,true,['conceal','unreachable:false','message']],['forbidden',true,true,['message','checkAccess:true']],
  ['session-changed',true,true,[]],
 ] as const){
  const calls:string[]=[];
  const handler=new Function('PersonalRequestError','client','clear','conceal','phone','message','checkAccess',compiled.code+';return featureFailure;')(
   PersonalRequestError,{signedIn},()=>calls.push('clear'),()=>calls.push('conceal'),{setUnreachable:(v:boolean)=>calls.push('unreachable:'+v)},(_text:string,owner?:string)=>calls.push(owner?'message:'+owner:'message'),(v:boolean)=>calls.push('checkAccess:'+v));
  handler(new PersonalRequestError(kind,'Synthetic refusal'),inline?'imagine':undefined);
  assert.deepEqual(calls,expected,kind+'/'+signedIn+'/'+inline);
 }
});

test('Imagine notice ownership handles offscreen failures, selection changes and unrelated global errors',async()=>{
 const {personalGlobalStatusVisible:visible}=await import('../personal/ui/sharedPresentation');
 const owned={status:'Synthetic operation refused',statusOwner:'imagine'};
 assert.equal(visible(owned,'history',owned.status),true);
 assert.equal(visible(owned,'imagine',owned.status),false,'one tool feedback surface');
 assert.equal(visible(owned,'history',''),false,'selection retired the old tool feedback');
 assert.equal(visible(owned,'history','Image saved.'),false,'successful retry retires earlier failure');
 assert.equal(visible({status:owned.status,statusOwner:''},'imagine',owned.status),true,'same words from another source remain visible');
 assert.equal(visible({status:'Connection unavailable'},'imagine',''),true);
});
