import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {NavigationController} from '../src/zer0/state/presentation';
const id='dc_11111111-1111-4111-8111-111111111111';
const capability={available:true,offline:true,providerId:'apple-speech-on-device',locale:'en-US',microphone:'authorized',speech:'authorized'};
const transcript={captureId:id,text:'spoken words',language:'en-US',providerId:capability.providerId,warnings:[]};
function deferred<T>() {let resolve!:(v:T)=>void,reject!:(e:Error)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
async function fixture() {
  const {DictationController}=await import('../src/zer0/dictation/controller');
  const nav=new NavigationController();nav.setDraft('before after');const final=deferred<typeof transcript>();let begins=0,cancels=0,finishes=0;
  const provider={capabilities:async()=>capability,begin:()=>{begins++;return {captureId:id,ready:Promise.resolve(),finish:()=>{finishes++;return final.promise;},cancel:async()=>{cancels++;return {captureId:id,cancelled:true as const};}};}};
  const controller=new DictationController(nav,provider,()=>id);controller.attach();await controller.refreshCapabilities();
  return {nav,controller,final,counts:()=>({begins,cancels,finishes})};
}
test('web-only provider is unavailable and never uses browser/cloud microphone recognition',async()=>{
  const {NativeSpeechToTextProvider}=await import('../src/zer0/dictation/provider');
  const caps=await new NativeSpeechToTextProvider(null).capabilities();assert.equal(caps.available,false);assert.equal(caps.offline,false);assert.match(caps.reason!,/native/);
});
test('native provider sends only closed capability/begin/finish/cancel messages and validates returned capture identity',async()=>{
  const {NativeSpeechToTextProvider}=await import('../src/zer0/dictation/provider');const messages:object[]=[];
  const provider=new NativeSpeechToTextProvider(async body=>{messages.push(body);return body.action==='capabilities'?capability:body.action==='finish'?transcript:body.action==='cancel'?{captureId:id,cancelled:true}:{captureId:id,recording:true};});
  await provider.capabilities();const capture=provider.begin({captureId:id,locale:'en-US'});await capture.ready;assert.deepEqual(await capture.finish(),transcript);await capture.cancel();
  assert.deepEqual(messages,[{action:'capabilities'},{action:'begin',captureId:id,locale:'en-US'},{action:'finish',captureId:id},{action:'cancel',captureId:id}]);
  const bad=new NativeSpeechToTextProvider(async body=>body.action==='finish'?{...transcript,captureId:'other'}:{captureId:id,recording:true});const other=bad.begin({captureId:id,locale:'en-US'});await other.ready;await assert.rejects(other.finish());
});
test('final text inserts at the captured caret once, remains editable, and works with offline backend/unloaded model',async()=>{
  const {nav,controller,final,counts}=await fixture();assert.equal(nav.getSnapshot().connection.status,'idle');
  controller.begin(7,7);controller.begin(0,0);await Promise.resolve();const finish=controller.finish();const duplicate=controller.finish();final.resolve(transcript);await Promise.all([finish,duplicate]);
  assert.equal(nav.getSnapshot().draft,'before spoken wordsafter');assert.deepEqual(counts(),{begins:1,cancels:0,finishes:1});assert.equal(nav.getSnapshot().selection.threadId,null);
  nav.setDraft('Owner edited');assert.equal(nav.getSnapshot().draft,'Owner edited');controller.dispose();
});
test('draft edits then reverts cannot be overwritten; completed displaced transcript needs explicit placement',async()=>{
  const {nav,controller,final}=await fixture();controller.begin(0,6);const finish=controller.finish();nav.setDraft('new');nav.setDraft('before after');final.resolve(transcript);await finish;
  assert.equal(nav.getSnapshot().draft,'before after');assert.equal(controller.getSnapshot().displaced?.text,'spoken words');
  controller.placeTranscript(0,6);assert.equal(nav.getSnapshot().draft,'spoken words after');assert.equal(controller.getSnapshot().displaced,null);controller.dispose();
});
test('chat switch cancels active capture and rejects late recognition without inserting into new draft',async()=>{
  const {nav,controller,final,counts}=await fixture();controller.begin(0,0);const finish=controller.finish();await nav.newChat();final.resolve(transcript);await finish;await Promise.resolve();
  assert.equal(nav.getSnapshot().draft,'');assert.equal(counts().cancels,1);assert.equal(controller.getSnapshot().displaced,null);controller.dispose();
});
test('Escape/focus cancellation and finish races retire capture; delayed permission response cannot insert',async()=>{
  const {controller,nav,final,counts}=await fixture();controller.begin(0,0);const finish=controller.finish();await controller.cancel('Focus lost');final.resolve(transcript);await finish;
  assert.equal(nav.getSnapshot().draft,'before after');assert.equal(counts().cancels,1);assert.match(controller.getSnapshot().message,/Focus lost/);controller.dispose();
});
test('permissions/locale unavailable explanations remain visible; microphone position is named and no Send action belongs to dictation',async()=>{
  const {DictationButton}=await import('../src/zer0/composer/DictationButton');const {controller}=await fixture();
  const markup=renderToStaticMarkup(React.createElement(DictationButton,{controller,input:{current:null}}));assert.match(markup,/aria-label="Local dictation"/);assert.match(markup,/Click/);assert.doesNotMatch(markup,/Send|Start model|grant/);controller.dispose();
});
test('permission response arriving after cancellation cannot activate recording or change the draft',async()=>{
  const {DictationController}=await import('../src/zer0/dictation/controller');const nav=new NavigationController();nav.setDraft('keep');const permission=deferred<void>();let cancels=0;
  const controller=new DictationController(nav,{capabilities:async()=>({...capability,microphone:'notDetermined',speech:'notDetermined'}),begin:()=>({captureId:id,ready:permission.promise,finish:async()=>transcript,cancel:async()=>{cancels++;return {captureId:id,cancelled:true};}})},()=>id);
  await controller.refreshCapabilities();controller.begin(0,0);assert.equal(controller.getSnapshot().phase,'permission-needed');await controller.cancel('Released/cancelled while permission pending');permission.resolve();await Promise.resolve();
  assert.equal(controller.getSnapshot().phase,'idle');assert.equal(nav.getSnapshot().draft,'keep');assert.equal(cancels,1);controller.dispose();
});
test('focused Option-Space toggles once, Escape cancels, and foreign native-end identities are ignored',async()=>{
  const {dictationShortcut}=await import('../src/zer0/composer/DictationButton');const event={key:' ',code:'Space',altKey:true,metaKey:false,ctrlKey:false,shiftKey:false,repeat:false};
  assert.equal(dictationShortcut(event,true),'toggle');assert.equal(dictationShortcut(event,false),null);assert.equal(dictationShortcut({...event,repeat:true},true),null);assert.equal(dictationShortcut({...event,metaKey:true},true),null);assert.equal(dictationShortcut({...event,key:'Escape'},false),'cancel');
  const {controller,counts}=await fixture();controller.begin(0,0);controller.captureEnded('foreign');assert.equal(counts().finishes,0);await controller.cancel();controller.dispose();
});
test('moving insertion selection then reverting retains final transcript instead of replacing the old selection',async()=>{
  const {nav,controller,final}=await fixture();controller.begin(0,6);controller.observeInsertionSelection(10,10);controller.observeInsertionSelection(0,6);
  const finished=controller.finish();final.resolve(transcript);await finished;assert.equal(nav.getSnapshot().draft,'before after');assert.equal(controller.getSnapshot().displaced?.text,'spoken words');controller.dispose();
});
test('focus departure to body/null cancels; intentional transfers between composer and microphone do not',async()=>{
  const {focusLeavesComposer}=await import('../src/zer0/composer/DictationButton');const field=new EventTarget(),mic=new EventTarget(),body=new EventTarget();
  assert.equal(focusLeavesComposer(field,null,field,mic),true);assert.equal(focusLeavesComposer(field,body,field,mic),true);assert.equal(focusLeavesComposer(field,mic,field,mic),false);assert.equal(focusLeavesComposer(mic,field,field,mic),false);
  const {controller,nav,final}=await fixture();controller.begin(0,6);const finish=controller.finish();if(focusLeavesComposer(field,body,field,mic))await controller.cancel('Composer focus lost.');final.resolve(transcript);await finish;assert.equal(nav.getSnapshot().draft,'before after');controller.dispose();
});

// Catch append-per-partial duplication, draft mutation, stale results and toggle races.
test('click toggle finishes once; provisional revisions replace preview only and preserve selected draft text',async()=>{
  const {controller,nav,final,counts}=await fixture();controller.toggle(7,12);await Promise.resolve();
  controller.receivePartial({captureId:id,text:'spoken',sequence:1});
  assert.equal(controller.getSnapshot().provisional?.draft,'before spokenafter');assert.equal(nav.getSnapshot().draft,'before after');
  controller.receivePartial({captureId:id,text:'spoken words',sequence:2});
  controller.receivePartial({captureId:id,text:'older',sequence:1});
  assert.equal(controller.getSnapshot().provisional?.draft,'before spoken wordsafter');
  controller.toggle(0,0);controller.toggle(0,0);final.resolve(transcript);await Promise.resolve();await Promise.resolve();
  assert.equal(nav.getSnapshot().draft,'before spoken wordsafter');assert.equal(controller.getSnapshot().provisional,null);
  assert.deepEqual(counts(),{begins:1,cancels:0,finishes:1});controller.dispose();
});
test('cancel/failure drop provisional speech without losing original draft and ignore retired updates',async()=>{
  for(const failure of [false,true]){
    const {controller,nav,final}=await fixture();controller.begin(0,6);controller.receivePartial({captureId:id,text:'temporary',sequence:1});
    if(failure){const finished=controller.finish();final.reject(new Error('recognition failed'));await finished;}else await controller.cancel();
    controller.receivePartial({captureId:id,text:'late',sequence:2});
    assert.equal(nav.getSnapshot().draft,'before after');assert.equal(controller.getSnapshot().provisional,null);controller.dispose();
  }
});
test('partial identity, bounds and ordering are checked and owner edits supersede the preview',async()=>{
  const {controller,nav,final}=await fixture();controller.begin(0,0);
  for(const partial of [{captureId:'foreign',text:'bad',sequence:1},{captureId:id,text:'bad',sequence:0},{captureId:id,text:'x'.repeat(8193),sequence:1}])controller.receivePartial(partial);
  assert.equal(controller.getSnapshot().provisional,null);
  controller.receivePartial({captureId:id,text:'hello',sequence:1});nav.setDraft('Owner change');
  assert.equal(controller.getSnapshot().provisional,null);
  controller.receivePartial({captureId:id,text:'late',sequence:2});assert.equal(controller.getSnapshot().provisional,null);
  const finished=controller.finish();final.resolve(transcript);await finished;
  assert.equal(nav.getSnapshot().draft,'Owner change');assert.equal(controller.getSnapshot().displaced?.text,'spoken words');controller.dispose();
});
test('second toggle during permission start cancels; a late permission response cannot restart',async()=>{
  const {DictationController}=await import('../src/zer0/dictation/controller');const nav=new NavigationController();nav.setDraft('keep');const ready=deferred<void>();let finishes=0,cancels=0;
  const controller=new DictationController(nav,{capabilities:async()=>capability,begin:()=>({captureId:id,ready:ready.promise,finish:async()=>{finishes++;return transcript;},cancel:async()=>{cancels++;return {captureId:id,cancelled:true};}})},()=>id);
  await controller.refreshCapabilities();controller.toggle(0,0);controller.toggle(0,0);ready.resolve();await Promise.resolve();await Promise.resolve();
  assert.equal(nav.getSnapshot().draft,'keep');assert.equal(finishes,0);assert.equal(cancels,1);assert.equal(controller.getSnapshot().phase,'idle');controller.dispose();
});
test('real microphone bindings toggle on clicks and keydown, never on pointer/key release, and route live events',async()=>{
  const {DictationButton}=await import('../src/zer0/composer/DictationButton');const {controller,nav,final,counts}=await fixture();
  const internals=(React as unknown as {__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE:{H:unknown}}).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous=internals.H,oldWindow=Object.getOwnPropertyDescriptor(globalThis,'window'),oldDocument=Object.getOwnPropertyDescriptor(globalThis,'document');
  const listeners=new Map<string,(event:unknown)=>void>(),effects:Array<()=>void|(()=>void)>=[],cleanups:Array<()=>void>=[];
  const field={selectionStart:7,selectionEnd:7,focus(){},setSelectionRange(){}};
  const surface={activeElement:field,hidden:false,addEventListener:(type:string,fn:(event:unknown)=>void)=>listeners.set(type,fn),removeEventListener:(type:string)=>listeners.delete(type)};
  Object.defineProperty(globalThis,'window',{configurable:true,value:surface});Object.defineProperty(globalThis,'document',{configurable:true,value:surface});
  internals.H={useRef:(value:unknown)=>({current:value}),useEffect:(fn:()=>void|(()=>void))=>effects.push(fn),useSyncExternalStore:(_subscribe:unknown,get:()=>unknown)=>get()};
  try{
    const element=DictationButton({controller,input:{current:field as unknown as HTMLTextAreaElement}});
    const button=(element.props as {children:React.ReactElement}).children;
    const props=button.props as {onClick:()=>void;onPointerDown:(event:unknown)=>void;onPointerUp?:()=>void;onKeyUp?:()=>void};
    for(const effect of effects){const cleanup=effect();if(cleanup)cleanups.push(cleanup);}
    props.onPointerDown({button:0,preventDefault(){}});assert.equal(counts().begins,0);
    props.onClick();await Promise.resolve();props.onPointerUp?.();listeners.get('keyup')?.({code:'Space'});
    assert.equal(counts().finishes,0);assert.equal(controller.getSnapshot().phase,'recording');
    listeners.get('zer0:dictation-partial')?.({detail:{captureId:id,text:'live words',sequence:1}});
    assert.equal(controller.getSnapshot().provisional?.draft,'before live wordsafter');assert.equal(nav.getSnapshot().draft,'before after');
    listeners.get('keydown')?.({key:' ',code:'Space',altKey:true,metaKey:false,ctrlKey:false,shiftKey:false,repeat:true,preventDefault(){}});assert.equal(counts().finishes,0);
    props.onClick();final.resolve(transcript);await Promise.resolve();await Promise.resolve();assert.equal(counts().finishes,1);assert.equal(nav.getSnapshot().draft,'before spoken wordsafter');
  }finally{
    cleanups.forEach(fn=>fn());controller.dispose();internals.H=previous;
    for(const [key,descriptor] of [['window',oldWindow],['document',oldDocument]] as const){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}
  }
  assert.equal(listeners.size,0);
});
test('composer displays provisional draft, blocks explicit composer Send until settled, then allows editing',async t=>{
  const {Composer}=await import('../src/zer0/composer/Composer');const {TaskController}=await import('../src/zer0/state/taskController');const {controller,nav}=await fixture();const task=new TaskController(nav);let sends=0;t.mock.method(task,'send',async()=>{sends++;});
  controller.begin(7,7);controller.receivePartial({captureId:id,text:'preview',sequence:1});
  const props={navigation:nav,state:nav.getSnapshot(),task,taskState:task.getSnapshot(),input:{current:null},dictation:controller,dictationState:controller.getSnapshot()};
  const nodes=(value:unknown):React.ReactElement[]=>Array.isArray(value)?value.flatMap(nodes):React.isValidElement(value)?[value,...nodes((value.props as {children?:unknown}).children)]:[];
  let tree=nodes(Composer(props)),field=tree.find(e=>e.type==='textarea')!.props as {value:string;readOnly:boolean;onKeyDown:(event:unknown)=>void};
  assert.equal(field.value,'before previewafter');assert.equal(field.readOnly,true);
  field.onKeyDown({key:'Enter',metaKey:true,shiftKey:false,altKey:false,nativeEvent:{isComposing:false},preventDefault(){}});assert.equal(sends,0);
  assert.equal((tree.find(e=>(e.props as Record<string,unknown>)['aria-label']==='Send')!.props as {disabled:boolean}).disabled,true);
  await controller.cancel();tree=nodes(Composer({...props,dictationState:controller.getSnapshot()}));field=tree.find(e=>e.type==='textarea')!.props as typeof field;
  assert.equal(field.value,'before after');assert.equal(field.readOnly,false);assert.equal(sends,0);controller.dispose();
});
