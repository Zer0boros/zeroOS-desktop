import {expandPresentation} from './sharedPresentationTestUtils';
import * as React from 'react';
export type TestElement = React.ReactElement<{children?: React.ReactNode; onClick?:()=>void; onOpenChange?:(open:boolean)=>void; disabled?:boolean; role?:string; className?:string; title?:string} & Pick<React.AriaAttributes, 'aria-label' | 'aria-selected'>>;
export function elements(node:React.ReactNode):TestElement[]{
 if(!React.isValidElement(node))return [];
 const expanded=expandPresentation(node);if(expanded)return elements(expanded);
 const e=node as TestElement;return [e,...React.Children.toArray(e.props.children).flatMap(elements)];
}
export function words(node:React.ReactNode):string{
 if(typeof node==='string'||typeof node==='number')return String(node);
 if(Array.isArray(node))return node.map(words).join(' ');
 if(React.isValidElement(node)){const expanded=expandPresentation(node);return words(expanded??(node as TestElement).props.children);}return '';
}
export function harness<T>(render:()=>T){
 const internals=(React as unknown as {__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE:{H:unknown}}).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
 const previous=internals.H,slots:unknown[]=[],effects=new Map<number,{deps?:unknown[];cleanup?:()=>void}>();let cursor=0,updates=0;let pending:Array<()=>void>=[];
 internals.H={
  useContext(context:{_currentValue:unknown}){cursor++;return context._currentValue;},
  useId(){const i=cursor++;if(!(i in slots))slots[i]=`fixture-id-${i}`;return slots[i];},
  useState(initial:unknown){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?(initial as ()=>unknown)():initial;
   return [slots[i],(v:unknown)=>{updates++;slots[i]=typeof v==='function'?(v as (p:unknown)=>unknown)(slots[i]):v;}];},
  useReducer(reducer:(state:unknown,action:unknown)=>unknown,initial:unknown,init?:(value:unknown)=>unknown){const i=cursor++;if(!(i in slots))slots[i]=init?init(initial):initial;return [slots[i],(action:unknown)=>{updates++;slots[i]=reducer(slots[i],action);}];},
  useRef(initial:unknown){const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];},
  useEffect(effect:()=>void|(()=>void),deps?:unknown[]){const i=cursor++,old=effects.get(i);if(!old||!deps||deps.some((v,j)=>!Object.is(v,old.deps?.[j])))pending.push(()=>{old?.cleanup?.();const c=effect();effects.set(i,{deps,cleanup:typeof c==='function'?c:undefined});});},
  useLayoutEffect(effect:()=>void|(()=>void),deps?:unknown[]){const i=cursor++,old=effects.get(i);if(!old||!deps||deps.some((v,j)=>!Object.is(v,old.deps?.[j])))pending.push(()=>{old?.cleanup?.();const c=effect();effects.set(i,{deps,cleanup:typeof c==='function'?c:undefined});});},
  useCallback(fn:unknown,deps:unknown[]){const i=cursor++;const old=slots[i] as {fn:unknown;deps:unknown[]}|undefined;if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))slots[i]={fn,deps};return (slots[i] as {fn:unknown}).fn;},useMemo(fn:()=>unknown){cursor++;return fn();},
  useSyncExternalStore(_subscribe:unknown,get:()=>unknown){cursor++;return get();},useDebugValue(){cursor++;},
 };
 return {render(){cursor=0;pending=[];return render();},flush(){const p=pending;pending=[];p.forEach(f=>f());},updates:()=>updates,
  unmount(){effects.forEach(e=>e.cleanup?.());effects.clear();},restore(){effects.forEach(e=>e.cleanup?.());internals.H=previous;}};
}
export const settle=async()=>{for(let i=0;i<8;i++)await new Promise<void>(r=>setImmediate(r));};
export function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}
