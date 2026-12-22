import assert from 'node:assert/strict';
import test from 'node:test';
import type {ReactElement} from 'react';
import {CopyText} from '../src/components/zeroos/CopyText';
import {elements,harness,words} from './phase2dUiHarness';

/** Native Copy path correction: the copy writes only the exact source path and never reads or exposes the clipboard. */
const button=(tree:unknown)=>(elements(tree as ReactElement) as ReactElement<{onClick:()=>void}>[]).find(n=>n.type==='button')!;
const tick=()=>new Promise(r=>setImmediate(r));

test('Copy path and Copy folder path write exactly their text, never read the clipboard and log nothing',async()=>{
 const writes:string[]=[],reads:string[]=[],logged:unknown[]=[];
 const clipboard={writeText:async(text:string)=>{writes.push(text);},readText:async()=>{reads.push('readText');return 'UNRELATED-OWNER-CLIPBOARD';},read:async()=>{reads.push('read');return [];}};
 const prior=Object.getOwnPropertyDescriptor(globalThis,'navigator'),consoles=(['log','info','warn','error','debug'] as const).map(k=>[k,console[k]] as const);
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard}});
 for(const [k] of consoles)console[k]=(...args:unknown[])=>{logged.push(args);};
 try{
  for(const [label,text] of [['Copy path','/synthetic/calc/app/index.html'],['Copy folder path','/synthetic/calc']]){
   const h=harness(()=>CopyText({text,label}));
   try{button(h.render()).props.onClick();await tick();const shown=words(h.render());
    assert.match(shown,/Copied/);assert.doesNotMatch(shown,/UNRELATED-OWNER-CLIPBOARD/);}finally{h.restore();}
  }
  assert.deepEqual(writes,['/synthetic/calc/app/index.html','/synthetic/calc']);
  assert.deepEqual(reads,[],'copy never reads existing clipboard contents');
  assert.deepEqual(logged,[],'copy logs nothing');
 }finally{
  for(const [k,f] of consoles)console[k]=f;
  if(prior)Object.defineProperty(globalThis,'navigator',prior);else Reflect.deleteProperty(globalThis,'navigator');
 }
});
