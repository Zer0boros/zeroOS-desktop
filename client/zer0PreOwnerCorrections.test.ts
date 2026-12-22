import assert from 'node:assert/strict';
import {CopyPathButton} from '../src/zer0/review/CopyPathButton';
import test from 'node:test';
import fs from 'node:fs';
import postcss from 'postcss';
import type {ReactElement} from 'react';
import {CopyText} from '../src/components/zeroos/CopyText';
import {EndingCard} from '../src/zer0/review/EndingCard';
import {BuildController} from '../src/zer0/state/buildController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {deferred,elements,harness,words} from './phase2dUiHarness';
import type {BuildResultView} from '../shared/buildObservation';

/** Run5 pre-Owner corrections: truthful native Copy path and readable Settings action rows. */
type Write=(text:string)=>Promise<void>;
function withClipboard(clipboard:{writeText:Write}|undefined,body:()=>Promise<void>|void){
 const prior=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:clipboard?{clipboard}:{}});
 return Promise.resolve().then(body).finally(()=>{if(prior)Object.defineProperty(globalThis,'navigator',prior);else Reflect.deleteProperty(globalThis,'navigator');});
}
const button=(tree:unknown)=>(elements(tree as ReactElement) as ReactElement<{onClick:()=>void}>[]).find(n=>n.type==='button')!;
const tick=()=>new Promise(r=>setImmediate(r));
const notAllowed=()=>Object.assign(new Error('The request is not allowed by the user agent or the platform in the current context'),{name:'NotAllowedError'});

const calls:string[]=[];
// WebKit grants clipboard writes only while the click's user activation is being processed.
test('Copy path asks the clipboard synchronously inside the click, not in a later task',()=>withClipboard({writeText:async()=>{calls.push('write');}},()=>{
 const h=harness(()=>CopyText({text:'/synthetic/calc/app/index.html',label:'Copy path'}));
 try{button(h.render()).props.onClick();assert.deepEqual(calls,['write'],'writeText must run before the click handler returns');}finally{h.restore();}
}));

test('Copy path reports Copied only after the exact text resolves and a retry clears a stale failure',async()=>{
 const writes:string[]=[];const pending:Array<ReturnType<typeof deferred<void>>>=[];
 await withClipboard({writeText:(text)=>{writes.push(text);const d=deferred<void>();pending.push(d);return d.promise;}},async()=>{
  const h=harness(()=>CopyText({text:'/synthetic/calc/app/index.html',label:'Copy path'}));
  try{
   button(h.render()).props.onClick();await tick();
   assert.doesNotMatch(words(h.render()),/Copied/,'pending write is not success');
   (navigator as {clipboard:{writeText:Write}}).clipboard.writeText=async()=>{throw notAllowed();};
   button(h.render()).props.onClick();await tick();assert.match(words(h.render()),/Copy unavailable/);
   (navigator as {clipboard:{writeText:Write}}).clipboard.writeText=(text)=>{writes.push(text);const d=deferred<void>();pending.push(d);return d.promise;};
   button(h.render()).props.onClick();await tick();
   assert.doesNotMatch(words(h.render()),/Copy unavailable/,'a new attempt must not keep showing an older failure');
   assert.doesNotMatch(words(h.render()),/Copied/);
   pending[1].resolve();await tick();assert.match(words(h.render()),/Copied/);
   assert.deepEqual(writes,['/synthetic/calc/app/index.html','/synthetic/calc/app/index.html']);
  }finally{h.restore();}
 });
});

test('a late result from an older Copy attempt cannot overwrite the newest outcome',async()=>{
 const pending:Array<{resolve:()=>void;reject:(e:unknown)=>void}>=[];
 await withClipboard({writeText:()=>new Promise<void>((resolve,reject)=>{pending.push({resolve,reject});})},async()=>{
  const h=harness(()=>CopyText({text:'/synthetic/calc',label:'Copy folder path'}));
  try{button(h.render()).props.onClick();button(h.render()).props.onClick();
   pending[1].resolve();await tick();assert.match(words(h.render()),/Copied/);
   pending[0].reject(notAllowed());await tick();assert.match(words(h.render()),/Copied/);assert.doesNotMatch(words(h.render()),/Copy unavailable/);
  }finally{h.restore();}
 });
});

test('refused or missing clipboard access stays a truthful failure with the reason in plain words',async()=>{
 await withClipboard({writeText:async()=>{throw notAllowed();}},async()=>{
  const h=harness(()=>CopyText({text:'/synthetic/calc',label:'Copy folder path'}));
  try{button(h.render()).props.onClick();await tick();const text=words(h.render()).replace(/\s+/g,' ');
   assert.match(text,/Copy unavailable: the system did not allow clipboard access for this click\./);assert.match(text,/Select and copy the text manually/);assert.doesNotMatch(text,/Copied/);
  }finally{h.restore();}
 });
 await withClipboard(undefined,async()=>{
  const h=harness(()=>CopyText({text:'/synthetic/calc',label:'Copy folder path'}));
  try{assert.doesNotThrow(()=>button(h.render()).props.onClick());await tick();const text=words(h.render()).replace(/\s+/g,' ');
   assert.match(text,/Copy unavailable: clipboard access is not available here\./);assert.doesNotMatch(text,/Copied/);
  }finally{h.restore();}
 });
});

test('saved result copy actions carry the exact verified file and folder paths',async()=>{
 const f=await conversationFixture();try{
  const result:BuildResultView={version:1,taskId:'saved',revision:'r',candidateDigest:'d'.repeat(64),state:'applied',directory:'/synthetic/zeroOS Workspaces/calc',files:[{path:'app/index.html',change:'updated'},{path:'app/old.js',change:'removed'}]};
  const fetcher:typeof fetch=async(input,init)=>{const u=new URL(String(input));if(u.pathname==='/coding/build/result')return new Response(JSON.stringify({ok:true,data:result}));if(u.pathname==='/coding/build/task')return new Response(JSON.stringify({ok:true,data:{version:1,id:'saved',revision:'r1',unchanged:false,reset:true,task:conversationView('saved',{status:'merged'}),steps:[],runs:[],nextCursor:null}}));return f.fetcher(input,init);};
  const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
  try{await build.selectTask('saved');await build.loadResult();
   // A5: the ending card carries per-file Copy path and Show in Finder (ResultCard's "Folder and paths" block is gone).
   const state=build.getSnapshot();let revealed=0;const h=harness(()=>EndingCard({state,onOpenReview:()=>false,onShowInFinder:()=>{revealed++;}}));
   try{const tree=h.render();
    // HSE 8ce8288: per-file Copy path is CopyPathButton (aria-label names the shown row path).
    const copies=(elements(tree) as ReactElement<{path?:string;shownPath?:string}>[]).filter(n=>n.type===CopyPathButton).map(n=>[n.props.shownPath,n.props.path]);
    assert.deepEqual(copies,[['app/index.html','/synthetic/zeroOS Workspaces/calc/app/index.html']],'removed files have no copy action');
    const finder=(elements(tree) as ReactElement<{onClick?:()=>void}>[]).find(n=>n.type==='button'&&words(n as never)==='Show in Finder');assert.ok(finder);finder.props.onClick!();assert.equal(revealed,1);
   }finally{h.restore();}
  }finally{build.dispose();}
 }finally{f.dispose();}
});

// Run5 screenshot18: a long folder path squeezed "Turn on automatic saving" into word fragments.
test('Settings control rows wrap long descriptions and never compress their action button',()=>{
 const css=postcss.parse(fs.readFileSync(new URL('../src/zer0/styles.css',import.meta.url),'utf8'));
 const decls=(selector:string)=>{const out:Record<string,string>={};css.walkRules(rule=>{if(rule.selector===selector)rule.walkDecls(d=>{out[d.prop]=d.value;});});return out;};
 const row=decls('.zer0-settings-control-row'),text=decls('.zer0-settings-control-row > div'),action=decls('.zer0-settings-control-row > button');
 assert.equal(row.display,'flex');assert.equal(row['flex-wrap'],'wrap','the action may move below a long description');
 assert.equal(text['min-width'],'0');assert.equal(text['overflow-wrap'],'anywhere','long paths break inside the description');
 assert.match(text.flex??'',/^1 1 \d+px$/,'description takes the free space and has a readable basis');
 assert.equal(action.flex,'0 0 auto','the action keeps its natural width');assert.equal(action['white-space'],'nowrap','button words stay on one line');
});
