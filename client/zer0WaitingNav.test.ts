// Kitty c10 G7 / Z-3: before Conversations load, the waiting shell must not offer Build, Tasks or Projects
// (contract C: no Build menu). Unprimed first render = the waiting state; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
const labels=(html:string)=>[...html.matchAll(/class="zer0-nav-action[^"]*"[^>]*aria-label="([^"]+)"/g)].map(m=>m[1]);
test('G7: the ZER0 waiting shell shows New Chat, History and Search only; no Build, Tasks or Projects',()=>{
 const html=renderToStaticMarkup(createElement(ZER0Shell));
 assert.match(html,/Waiting for zeroOS to start/);
 assert.deepEqual(labels(html).filter(l=>['New Chat','Build','Projects','Tasks','History','Search'].includes(l)),['New Chat','History','Search']);
 assert.doesNotMatch(html,/Recent Tasks/);
});
test('G7: a sidebar without a controller or Conversations (conversation shell) offers no Build, Tasks or Projects',()=>{
 const html=renderToStaticMarkup(createElement(NavigationSidebar,{compact:false,overlay:false,onToggle:()=>{},conversationShell:true} as never));
 for(const l of ['Build','Tasks','Projects'])assert.ok(!labels(html).includes(l),l);
 assert.ok(labels(html).includes('New Chat'));assert.doesNotMatch(html,/Recent Tasks/);
});
test('G7: the Build sidebar (no conversation shell) is unchanged',()=>{
 const html=renderToStaticMarkup(createElement(NavigationSidebar,{compact:false,overlay:false,onToggle:()=>{}}));
 for(const l of ['New Chat','Build','Projects','Tasks','History','Search'])assert.ok(labels(html).includes(l),l);
});
// Helper2 b06 review L2: the waiting shell (ZER0Shell.tsx:114) passes compact={panels.navigation==='compact'};
// the compact rail must also offer no Build, Tasks or Projects. A compact-width first render is the compact layout.
const compactRender=(el:ReturnType<typeof createElement>)=>{
 const g=globalThis as {window?:unknown};const had=Object.prototype.hasOwnProperty.call(g,'window'),prev=g.window;
 g.window={innerWidth:800,location:{hash:'',pathname:'/',search:'',href:'https://zeroos.home.arpa:8443/'},addEventListener(){},removeEventListener(){}};
 try{return renderToStaticMarkup(el);}finally{if(had)g.window=prev;else delete g.window;}
};
test('L2: the compact ZER0 waiting shell shows New Chat, History and Search only; no Build, Tasks or Projects',()=>{
 const html=compactRender(createElement(ZER0Shell));
 assert.match(html,/Waiting for zeroOS to start/);
 assert.match(html,/data-layout="compact"/);assert.match(html,/data-navigation="compact"/);
 assert.deepEqual(labels(html).filter(l=>['New Chat','Build','Projects','Tasks','History','Search'].includes(l)),['New Chat','History','Search']);
 assert.doesNotMatch(html,/Recent Tasks/);
});
test('L2: a compact conversation-shell sidebar offers no Build, Tasks or Projects',()=>{
 const html=renderToStaticMarkup(createElement(NavigationSidebar,{compact:true,overlay:false,onToggle:()=>{},conversationShell:true} as never));
 assert.deepEqual(labels(html).filter(l=>['New Chat','Build','Projects','Tasks','History','Search'].includes(l)),['New Chat','History','Search']);
 assert.doesNotMatch(html,/Recent Tasks/);
});
test('L2: an overlay conversation-shell sidebar offers no Build, Tasks or Projects',()=>{
 const html=renderToStaticMarkup(createElement(NavigationSidebar,{compact:true,overlay:true,onToggle:()=>{},conversationShell:true} as never));
 assert.deepEqual(labels(html).filter(l=>['New Chat','Build','Projects','Tasks','History','Search'].includes(l)),['New Chat','History','Search']);
 assert.doesNotMatch(html,/Recent Tasks/);
});
