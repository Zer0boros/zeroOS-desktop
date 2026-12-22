import {useEffect,useRef,useState,type RefObject} from 'react';
import type {BuildStatus} from '../../../shared/buildObservation';

/* Presentation-only motion helpers. Every input is an existing observed signal; nothing
   here grants authority, infers progress or survives a reload. */

/** Composer task light: observed work on a verified connection only. */
export function composerActivity({connected,working}:{connected:boolean;working:boolean}){return connected&&working;}

export type SendState='idle'|'working'|'stopping'|'saved';
/** Stop wins while anything is stoppable; "saved" is shown only after a verified save. */
export function sendState({stoppable,stopping,saved}:{stoppable:boolean;stopping:boolean;saved:boolean}):SendState{
 if(stoppable)return stopping?'stopping':'working';
 return saved?'saved':'idle';
}

export type TaskObservation={id:string;active:boolean;status:BuildStatus|string;saved:boolean}|null;
/** A fresh, observed transition of the same task from active to merged with a recorded saved version.
 *  Failed, cancelled, review-only, unknown, stale or reopened finishes never count. */
export function savedCompletion(previous:TaskObservation,next:TaskObservation,stale:boolean){
 return !stale&&!!previous&&!!next&&previous.id===next.id&&previous.active&&!next.active&&next.status==='merged'&&next.saved;
}
export const SAVED_GLYPH_MS=1800;
/** Shows the saved glyph briefly after a verified save; resets on any other task change. */
export function useSavedCompletion(task:{id:string;active:boolean;status:string;savedVersion?:unknown}|null,stale:boolean){
 const previous=useRef<TaskObservation>(null),[saved,setSaved]=useState(false);
 const next:TaskObservation=task?{id:task.id,active:task.active,status:task.status,saved:!!task.savedVersion}:null;
 const key=next?`${next.id}:${next.active}:${next.status}:${next.saved}:${stale}`:`none:${stale}`;
 useEffect(()=>{
  const completed=savedCompletion(previous.current,next,stale);previous.current=next;
  if(!completed){setSaved(false);return;}
  setSaved(true);const timer=setTimeout(()=>setSaved(false),SAVED_GLYPH_MS);return()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- key captures every compared field
 },[key]);
 return saved;
}

/** Circle from the chosen swatch's centre to the farthest viewport corner. */
export function revealOrigin(rect:{left:number;top:number;width:number;height:number},viewport:{width:number;height:number}){
 const x=Math.round(rect.left+rect.width/2),y=Math.round(rect.top+rect.height/2);
 return {x,y,radius:Math.ceil(Math.hypot(Math.max(x,viewport.width-x),Math.max(y,viewport.height-y)))};
}
type RevealDocument={startViewTransition?:(update:()=>void)=>{ready:Promise<unknown>};documentElement:{animate?:(keyframes:Keyframe[],options:KeyframeAnimationOptions&{pseudoElement?:string})=>unknown}};
/** Applies the theme inside a view transition when supported; any absence or failure applies directly.
 *  The selection itself never waits on, or depends on, the effect. */
export function revealTheme(apply:()=>void,origin:{x:number;y:number;radius:number},{doc,reducedMotion}:{doc:RevealDocument;reducedMotion:boolean}):'transition'|'direct'{
 if(reducedMotion||typeof doc.startViewTransition!=='function'){apply();return 'direct';}
 let applied=false;
 try{
  const transition=doc.startViewTransition(()=>{applied=true;apply();});
  void transition.ready.then(()=>doc.documentElement.animate?.(
   [{clipPath:`circle(0px at ${origin.x}px ${origin.y}px)`},{clipPath:`circle(${origin.radius}px at ${origin.x}px ${origin.y}px)`}],
   {duration:520,easing:'cubic-bezier(.22,1,.36,1)',pseudoElement:'::view-transition-new(root)'},
  )).catch(()=>{/* Decoration only; the theme is already applied. */});
  return 'transition';
 }catch{if(!applied)apply();return 'direct';}
}
export function revealFromElement(element:Element|null,apply:()=>void){
 if(!element||typeof window==='undefined'){apply();return;}
 let reducedMotion=true;try{reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;}catch{/* Unknown preference: no effect. */}
 revealTheme(apply,revealOrigin(element.getBoundingClientRect(),{width:window.innerWidth,height:window.innerHeight}),{doc:document as unknown as RevealDocument,reducedMotion});
}

/** Cards and panel borders that may show the pointer glow; never whole regions. */
export const GLOW_TARGETS='.zer0-record-card, .zer0-context-card, .zer0-settings-group, .zer0-chat-field';
export function glowPosition(rect:{left:number;top:number},clientX:number,clientY:number){
 return {x:`${Math.round(clientX-rect.left)}px`,y:`${Math.round(clientY-rect.top)}px`};
}
/** One passive listener on the shell; at most one style write per frame on one element.
 *  No React state, no logging, nothing stored. Off for touch and reduced motion. */
export function usePointerGlow(root:RefObject<HTMLElement|null>){
 useEffect(()=>{
  const host=root.current;if(!host||typeof window==='undefined')return;
  let enabled=false;try{enabled=window.matchMedia('(hover: hover) and (pointer: fine)').matches&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches;}catch{/* Unknown capability: stay off. */}
  if(!enabled)return;
  let frame=0,current:HTMLElement|null=null,pending:{target:HTMLElement|null;x:number;y:number}|null=null;
  const clear=()=>{if(current){current.removeAttribute('data-zer0-glow');current.style.removeProperty('--zer0-glow-x');current.style.removeProperty('--zer0-glow-y');}current=null;};
  const paint=()=>{frame=0;const next=pending;pending=null;if(!next)return;
   if(next.target!==current)clear();
   if(!next.target)return;
   const position=glowPosition(next.target.getBoundingClientRect(),next.x,next.y);
   next.target.style.setProperty('--zer0-glow-x',position.x);next.target.style.setProperty('--zer0-glow-y',position.y);
   if(next.target!==current){next.target.setAttribute('data-zer0-glow','true');current=next.target;}
  };
  const move=(event:PointerEvent)=>{
   if(event.pointerType&&event.pointerType!=='mouse')return;
   const target=event.target instanceof Element?event.target.closest<HTMLElement>(GLOW_TARGETS):null;
   pending={target:target&&host.contains(target)?target:null,x:event.clientX,y:event.clientY};
   if(!frame)frame=requestAnimationFrame(paint);
  };
  const leave=()=>{pending={target:null,x:0,y:0};if(!frame)frame=requestAnimationFrame(paint);};
  host.addEventListener('pointermove',move,{passive:true});host.addEventListener('pointerleave',leave);
  return()=>{cancelAnimationFrame(frame);host.removeEventListener('pointermove',move);host.removeEventListener('pointerleave',leave);clear();};
 },[root]);
}
