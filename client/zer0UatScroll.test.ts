import assert from 'node:assert/strict';
import test from 'node:test';
import {TranscriptScrollPolicy,buildTranscriptContent} from '../src/zer0/chat/useTranscriptScroll';
import {conversationFixture as fixture,conversationView as view} from './fixtures/zer0ConversationFixture';
test('meaningful Build changes follow at bottom; elapsed-only observation never scrolls',async()=>{
 const f=await fixture();try{f.setHead(view('t',{status:'generating',active:true}));await f.build.selectTask('t');const state=f.build.getSnapshot();
 const p=new TranscriptScrollPolicy(),first=buildTranscriptContent(state);assert.equal(p.update('c',first,0,false),'jump');
 const elapsed=buildTranscriptContent({...state,task:{...state.task!,budget:{...state.task!.budget,elapsedMs:9999}},loading:true});assert.equal(elapsed,first);assert.equal(p.update('c',elapsed,0,false),'stay');
 const progress=buildTranscriptContent({...state,steps:[{n:1,action:'WRITE',path:'app/a.js',outcome:'confirmed',summary:'written'}]});assert.notEqual(progress,first);assert.equal(p.update('c',progress,0,false),'jump');
 p.observe(50,1000,300);const saved=buildTranscriptContent({...state,task:{...state.task!,status:'merged',active:false,savedVersion:{commit:'a',parent:'b',tree:'c'}}});assert.equal(p.update('c',saved,0,false),'unread');assert.equal(p.update('c',saved,0,false),'stay');
 p.observe(700,1000,300);assert.equal(p.update('c',first,0,true),'unread');
 }finally{f.dispose();}
});

import {useTranscriptScroll} from '../src/zer0/chat/useTranscriptScroll';
import {harness} from './phase2dUiHarness';
test('hook preserves reading position/selection, exposes Jump, and restores visits without treating another chat Send as local',()=>{
 const old=Object.getOwnPropertyDescriptor(globalThis,'window');let selection=false;
 Object.defineProperty(globalThis,'window',{configurable:true,value:{getSelection:()=>({isCollapsed:!selection})}});
 let id='a',sequence=0,activity='one',visible=true;
 const el={scrollTop:0,scrollHeight:1000,clientHeight:300,scrollTo({top}:{top:number}){this.scrollTop=top;}};
 const h=harness(()=>useTranscriptScroll(id,[],sequence,activity,visible));
 const render=()=>{const v=h.render();v.ref.current=el as HTMLDivElement;h.flush();return h.render();};
 try{
 let v=render();el.scrollTop=120;v.onScroll();activity='two';v=render();assert.equal(el.scrollTop,120);assert.equal(v.showJump,true);
 selection=true;el.scrollTop=700;v.onScroll();activity='three';v=render();assert.equal(el.scrollTop,700);assert.equal(v.showJump,true);selection=false;
 v.jump();assert.equal(el.scrollTop,1000);v=render();assert.equal(v.showJump,false);
 el.scrollTop=140;v.onScroll();visible=false;render();el.scrollTop=0;visible=true;render();assert.equal(el.scrollTop,140,'History view preserves prior reading position');
 id='b';render();sequence++;render();id='a';render();assert.equal(el.scrollTop,140,'sending in B must not jump A');
 }finally{h.restore();if(old)Object.defineProperty(globalThis,'window',old);else Reflect.deleteProperty(globalThis,'window');}
});
