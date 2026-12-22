import assert from 'node:assert/strict';
import {test} from 'node:test';
import {checkHtmlStatic} from './codingHtmlChecks.js';
const checks=(text:string)=>checkHtmlStatic('app/index.html',text);
const good=(text:string)=>{const evidence=checks(text);assert.ok(evidence.every(e=>e.ok),JSON.stringify(evidence));return evidence;};
const bad=(text:string,pattern:RegExp)=>{const evidence=checks(text);assert.ok(evidence.some(e=>!e.ok&&pattern.test(e.label+' '+e.detail)),JSON.stringify(evidence));};

test('classic and module grammar differ; module scopes are independent, classic globals are shared',()=>{
 bad('<script>export const a=1;</script>',/Classic/);
 bad('<script>await Promise.resolve();</script>',/Classic/);
 bad('<script>return 1;</script>',/Classic/);
 good('<script type="module">export const a=1; await Promise.resolve();</script>');
 good('<script type="module">let x=1;</script><script type="module">let x=2;</script>');
 bad('<script>let x=1;</script><script>let x=2;</script>',/global declarations/);
 good('<script>"use strict"; let x=1;</script><script>with ({}) {}</script>');
 bad('<script type="module"><!-- comment\nlet x=1;</script>',/Module/);
 good('<script><!-- comment\nlet x=1;\n// -->\n</script>');
});
test('static checks do not execute code, resolve imports or access generated globals',()=>{
 good('<script>throw new Error("must never run"); globalThis.__htmlExecuted = true;</script>');
 assert.equal((globalThis as any).__htmlExecuted,undefined);
 const evidence=good('<script type="module">import "https://invalid.invalid/never-fetch.js"; throw 42;</script>');
 assert.match(evidence[0].detail,/import resolution.*NOT CHECKED/);
});
test('raw text, inert templates, comments, quoted attributes and data blocks cannot become fake scripts',()=>{
 good('<!-- <script>const =;</script> --><style>/* <script>const =;</script> */</style><textarea><script>const =;</script></textarea><template><script>const =;</script></template><div title="<script>const =;</script>"></div><script type="application/json">{bad JSON}</script><script>const fine=1;</script>');
 good('<!DOCTYPE html PUBLIC "<script>const =;</script>"><script>const fine=1;</script>');
 bad('<script>const s="</script>";</script>',/syntax/);
});
test('module-private bare handlers fail; explicit global bridges and module listeners remain compatible',()=>{
 bad('<button onclick="go()">Go</button><script type="module">function go(){}</script>',/module-local/);
 good('<button onclick="go()">Go</button><script type="module">function go(){} window.go=go;</script>');
 good('<button onclick="go()">Go</button><script type="module">function go(){} Object.assign(window,{go});</script>');
 good('<button id="go">Go</button><script type="module">function run(){} document.querySelector("#go").addEventListener("click",run);</script>');
 good('<button onclick="go()">Go</button><script>function go(){}</script><script type="module">function go(){}</script>');
 const external=good('<button onclick="go()">Go</button><script src="other.js"></script><script type="module">function go(){}</script>');
 assert.match(external[0].detail,/External scripts \(1\).*NOT CHECKED/);
});
test('unsupported extraction is unavailable, never a syntax or behavioral PASS',()=>{
 for(const html of ['<svg><script>const =;</script></svg>','<script type="&#109;odule">const =;</script>','<script>let x=1;','<template><div></div>']){
  const e=checks(html);assert.ok(e.some(x=>!x.ok&&/unavailable/.test(x.label)));
 }
 const limited=good('<script src="remote.js"></script><script type="application/json">{}</script>');
 assert.match(limited[0].detail,/Parsed 0.*External scripts \(1\), data blocks \(1\).*NOT CHECKED/);
});

test('browser globals and element/form methods are ambiguous providers, not proven module wiring failures',()=>{
 for(const name of ['alert','confirm','prompt','open','print','focus','blur','click','submit','reset','fetch','setTimeout','Object']){
  good(`<button onclick="${name}()">Go</button><script type="module">function ${name}(){}</script>`);
 }
});

test('fresh app entrypoint detects only an unambiguous duplicate script directory',()=>{
 const page='app/index.html',files=new Set([page,'app/script.js','app/main.mjs']);
 const broken='<script src="app/script.js"></script>';
 assert.equal(checkHtmlStatic('app/index.htm',broken,new Set([...files,'app/index.htm']))[0].ok,false);
 for(const html of [broken,'<SCRIPT TYPE=module src="./app/main.mjs?v=2#start"></SCRIPT>']){
  const failure=checkHtmlStatic(page,html,files).find(e=>!e.ok);
  assert.equal(failure?.label,'HTML script path · app/index.html');
  assert.match(failure!.detail,/app\/app\/(script\.js|main\.mjs)/);
 }
 for(const html of [
  '<script src="./script.js"></script>', '<script src="/app/script.js"></script>',
  '<script src="https://example.invalid/app/script.js"></script>',
  '<script src="app/unknown.js"></script>', '<script nomodule src="app/script.js"></script>',
  '<script type="application/json" src="app/script.js"></script>',
  '<base href="../">'+broken, '<template>'+broken+'</template>',
  '<!--'+broken+'-->', '<textarea>'+broken+'</textarea>'
 ]) assert.ok(checkHtmlStatic(page,html,files).every(e=>e.ok),html);
 for(const nested of ['app/app/script.js','app/App/SCRIPT.js'])
  assert.ok(checkHtmlStatic(page,broken,new Set([...files,nested])).every(e=>e.ok));
 assert.ok(checkHtmlStatic('index.html',broken,new Set([...files,'index.html'])).every(e=>e.ok));
 assert.ok(checkHtmlStatic(page,broken).every(e=>e.ok),'existing project has no full inventory');
});

test('a fresh page reports the missing script location and the unique generated alternative',()=>{
 const page='app/index.html';
 for(const [src,target,missing] of [
  ['app/scripts/rain.js','scripts/rain.js','app/app/scripts/rain.js'],
  ['scripts/rain.js','rain.js','app/scripts/rain.js'],
  ['./lib/ui/render.mjs?v=3#start','js/ui/render.mjs','app/lib/ui/render.mjs'],
  ['widget.cjs','plugins/widget.cjs','app/widget.cjs'],
 ]) {
  const files=new Set([page,'app/'+target]);
  const check=(path:string)=>checkHtmlStatic(page,'<script type="module" src="'+path+'"></script>',files);
  const failure=check(src).find(e=>!e.ok);
  assert.equal(failure?.label,'HTML script path · app/index.html',src);
  assert.ok(failure!.detail.includes('missing '+missing+'.'),failure!.detail);
  assert.ok(failure!.detail.includes('Use '+target+' relative to the page'),failure!.detail);
  assert.ok(check('./'+target+'?v=3#start').every(e=>e.ok),target);
 }
});

test('literal text and script-like names do not invent a script or hide an actual one',()=>{
 const page='app/index.html',files=new Set([page,'app/rain.js']);
 const check=(html:string)=>checkHtmlStatic(page,html,files);
 for(const name of [' script','\tscript','\nscript','script.example','script\u00a0']){
  const text='<'+name+' src="scripts/rain.js"></script>';
  assert.ok(check(text).every(e=>e.ok),text);
  assert.equal(check(text+'<SCRIPT\nsrc="scripts/rain.js"></SCRIPT>')[0].label,'HTML script path · app/index.html');
 }
 assert.ok(check('2 < script and 3 > 2').every(e=>e.ok));
 assert.equal(check('2 < script and <script src="scripts/rain.js"></script>')[0].label,'HTML script path · app/index.html');
});

test('fresh inventory feedback ignores unproven routes and unavailable or ambiguous alternatives',()=>{
 const page='app/index.html';
 const check=(src:string,files?:string[])=>checkHtmlStatic(page,'<script src="'+src+'"></script>',
  files && new Set(files));
 for(const src of [
  'https://example.invalid/scripts/rain.js','//example.invalid/scripts/rain.js','/scripts/rain.js',
  '../scripts/rain.js','./src/../scripts/rain.js','%73cripts/rain.js','{{assets}}/rain.js',
  'scripts&#47;rain.js','data:text/javascript,rain.js','scripts\\rain.js','scripts/not-created.js',
 ]) assert.ok(check(src,[page,'app/rain.js']).every(e=>e.ok),src);
 for(const files of [
  undefined,['app/rain.js'],[page,'other/rain.js'],[page,'app/one/rain.js','app/two/rain.js'],
  [page,'app/rain.js','app/Scripts/RAIN.js'],[page,'app/scripts/rain.js','app/rain.js'],
 ]) assert.ok(check('scripts/rain.js',files).every(e=>e.ok),JSON.stringify(files));
});
