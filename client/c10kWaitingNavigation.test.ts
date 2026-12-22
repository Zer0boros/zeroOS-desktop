// C10 D3 pin (Kitty Z-3/Z-4): while waiting for zeroOS the shell offers chat-only navigation.
// Build, Tasks and Projects are absent from the DOM (and so from the accessibility tree) while
// waiting, and stay absent once a conversation controller is present.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';

const CODING=['Build','Tasks','Projects'];
const nav=(html:string)=>{const start=html.indexOf('<nav aria-label="Main navigation"');assert.ok(start>=0,'main navigation rendered');return html.slice(start,html.indexOf('</nav>',start));};
const labels=(html:string)=>[...nav(html).matchAll(/aria-label="([^"]+)"/g)].map(m=>m[1]).filter(l=>l!=='Main navigation');

test('Z-3: the waiting shell shows New Chat and the waiting copy, with no Build, Tasks or Projects',()=>{
 const html=renderToStaticMarkup(createElement(ZER0Shell));
 assert.match(html,/<h1>New Chat<\/h1>/);
 assert.ok(html.includes('<p>Waiting for zeroOS to start</p>'));
 assert.ok(html.includes('<span>Waiting for zeroOS</span>'));
 const shown=labels(html);
 assert.ok(shown.includes('New Chat'),shown.join(','));
 for(const item of CODING){assert.ok(!shown.includes(item),`${item} offered while waiting`);assert.ok(!nav(html).includes(`<span>${item}</span>`),`${item} text while waiting`);}
});

test('Z-4: chat navigation keeps Build, Tasks and Projects absent once loaded; the conversation shell (conversationShell) matches it without a controller',()=>{
 const base={compact:false,overlay:false,onToggle(){}};
 const chat={canOpenNewChat:()=>true,canNavigate:()=>true,newChat(){}} as unknown as NonNullable<Parameters<typeof NavigationSidebar>[0]['chat']>;
 const loaded=labels(renderToStaticMarkup(createElement(NavigationSidebar,{...base,chat})));
 const waiting=labels(renderToStaticMarkup(createElement(NavigationSidebar,{...base,conversationShell:true})));
 assert.deepEqual(waiting,loaded);
 for(const item of CODING){assert.ok(!loaded.includes(item));assert.ok(!waiting.includes(item));}
 assert.ok(loaded.includes('New Chat'));
});

test('New Chat respects controller refusal even when navigation is allowed',()=>{
 for(const allowed of [false,true]){
  const chat={canNavigate:()=>true,canOpenNewChat:()=>allowed,newChat(){}} as unknown as NonNullable<Parameters<typeof NavigationSidebar>[0]['chat']>;
  const markup=renderToStaticMarkup(createElement(NavigationSidebar,{compact:false,overlay:false,onToggle(){},chat}));
  const button=markup.match(/<button[^>]*aria-label="New Chat"[^>]*>/)?.[0];
  assert.ok(button);
  assert.equal(button.includes('disabled='),!allowed);
 }
});
