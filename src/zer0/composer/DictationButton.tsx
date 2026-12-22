import {useEffect,useRef,useSyncExternalStore,type RefObject} from 'react';
import {Mic} from 'lucide-react';
import type {DictationController} from '../dictation/controller';
export function dictationShortcut(event:Pick<KeyboardEvent,'key'|'code'|'altKey'|'metaKey'|'ctrlKey'|'shiftKey'|'repeat'>,focused:boolean):'toggle'|'cancel'|null {
  if(event.key==='Escape')return 'cancel';
  return focused&&event.code==='Space'&&event.altKey&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.repeat?'toggle':null;
}
export function focusLeavesComposer(target:EventTarget|null,next:EventTarget|null,field:EventTarget|null,mic:EventTarget|null){return (target===field||target===mic)&&next!==field&&next!==mic;}
export function DictationButton({controller,input}:{controller:DictationController;input:RefObject<HTMLTextAreaElement|null>}) {
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot),button=useRef<HTMLButtonElement>(null);
  const toggle=()=>{const field=input.current;if(!field)return;field.focus();controller.toggle(field.selectionStart,field.selectionEnd);};
  useEffect(()=>{
    const cancel=()=>{void controller.cancel('Focus lost. Capture cancelled.');};
    const focus=(event:FocusEvent)=>{if(event.target!==input.current&&event.target!==button.current)cancel();};
    const departure=(event:FocusEvent)=>{if(focusLeavesComposer(event.target,event.relatedTarget,input.current,button.current))cancel();};
    // Preview rendering can move the DOM caret. It must not displace the saved insertion.
    const selection=()=>{const field=input.current;if(field&&!controller.getSnapshot().capturing)controller.observeInsertionSelection(field.selectionStart,field.selectionEnd);};
    controller.setSelectionSource(()=>{const field=input.current;return field?{start:field.selectionStart,end:field.selectionEnd}:null;});
    const visibility=()=>{if(document.hidden)cancel();};
    const keydown=(event:KeyboardEvent)=>{
      const focused=document.activeElement===input.current,action=dictationShortcut(event,focused);
      if(action==='cancel')void controller.cancel('Escape cancelled capture.');
      if(focused&&event.code==='Space'&&event.altKey)event.preventDefault();
      if(action==='toggle'){const field=input.current;if(field)controller.toggle(field.selectionStart,field.selectionEnd);}
    };
    const ended=(event:Event)=>controller.captureEnded((event as CustomEvent<{captureId?:unknown}>).detail?.captureId);
    const partial=(event:Event)=>controller.receivePartial((event as CustomEvent<unknown>).detail);
    document.addEventListener('focusin',focus);document.addEventListener('focusout',departure);document.addEventListener('selectionchange',selection);document.addEventListener('visibilitychange',visibility);document.addEventListener('keydown',keydown);window.addEventListener('blur',cancel);window.addEventListener('zer0:dictation-ended',ended);window.addEventListener('zer0:dictation-partial',partial);
    return()=>{controller.setSelectionSource(null);document.removeEventListener('focusin',focus);document.removeEventListener('focusout',departure);document.removeEventListener('selectionchange',selection);document.removeEventListener('visibilitychange',visibility);document.removeEventListener('keydown',keydown);window.removeEventListener('blur',cancel);window.removeEventListener('zer0:dictation-ended',ended);window.removeEventListener('zer0:dictation-partial',partial);};
  },[controller,input]);
  useEffect(()=>{if(state.insertion&&input.current&&document.activeElement===input.current)input.current.setSelectionRange(state.insertion.caret,state.insertion.caret);},[state.insertion,input]);
  const blocked=state.phase==='processing'||!state.capturing&&(!state.capability?.available||!state.capability.offline);
  return <span className="zer0-dictation-control"><button ref={button} type="button" className={`zer0-icon-button zer0-dictation is-${state.phase}`} disabled={blocked} aria-label="Local dictation" aria-pressed={!!state.capturing}
    title={blocked?state.message:state.capturing?'Click microphone or ⌥Space to finish local dictation · Escape cancels':state.phase==='permission-needed'?`${state.message} Click microphone or ⌥Space to request normal macOS consent.`:'Click microphone or ⌥Space to begin local dictation; click again to finish'}
    onPointerDown={event=>{if(event.button===0)event.preventDefault();}}
    onClick={toggle} onKeyDown={event=>{if(event.repeat&&(event.key===' '||event.key==='Enter'))event.preventDefault();}}><Mic size={18}/></button></span>;
}
