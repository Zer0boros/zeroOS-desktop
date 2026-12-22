import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {Rule} from 'postcss';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
import {chatDisplayTitle,shortCodingChatTitle} from '../src/zer0/navigation/chatTitle';
import {NavigationController} from '../src/zer0/state/presentation';
import type {ConversationController,ConversationState} from '../src/zer0/state/conversationController';
import {loadCss} from './themeTokenTestUtils';

const css=loadCss(new URL('../src/zer0/styles.css',import.meta.url).pathname);
/** Declarations for `selector`, keyed by enclosing at-rule params ('' for top level); later rules win. */
function decls(selector:string){
 const out:Record<string,Record<string,string>>={};
 css.walkRules((rule:Rule)=>{
  if(!rule.selectors.includes(selector))return;
  const scope=rule.parent?.type==='atrule'?(rule.parent as {params:string}).params:'';
  rule.each(node=>{if(node.type==='decl')(out[scope]??={})[node.prop]=node.value;});
 });
 return out;
}
const title='make me a beautiful colored html page with hello world in it and a glowing gradient background';
const conversations={experienceForNew:'zer0',phase:'idle',selectedId:'chat-1',stale:false,workspace:{schemaVersion:5,access:'user',revision:1,currentId:'chat-1',savedAt:1,conversations:[{id:'chat-1',title,experience:'zer0',createdAt:1,updatedAt:1,state:'active',messages:[]}]}} as unknown as ConversationState;
const base=new NavigationController().getSnapshot();
const online={...base,connection:{...base.connection,status:'online',observation:{lifecycle:'ready',acceptingAIRequests:true},error:null}} as never;

test('sidebar column cannot grow past the sidebar, so long titles ellipsize',()=>{
 assert.equal(decls('.zer0-organizer')['']?.['grid-template-columns'],'minmax(0,1fr)','organizer track is bounded by the sidebar width');
 const title=decls('.zer0-chat-row-title > span:first-child')[''];
 assert.equal(title?.['text-overflow'],'ellipsis');assert.equal(title?.['white-space'],'nowrap');assert.equal(title?.overflow,'hidden');
});

test('the ellipsis stays put and row actions have reserved space',()=>{
 assert.equal(decls('.zer0-chat-organize-row')['']?.['grid-template-columns'],'minmax(0,1fr) 28px');
 const actions=decls('.zer0-chat-organize-row > .zer0-chat-row-actions');
 assert.equal(actions['']?.opacity,'0');
 assert.equal(actions['(hover:none)']?.opacity,'1');
 assert.equal(decls('.zer0-chat-organize-row:hover > .zer0-chat-row-actions')['']?.opacity,'1');
 assert.equal(decls('.zer0-chat-organize-row:focus-within > .zer0-chat-row-actions')['']?.opacity,'1');
});

test('new and legacy Coding chat titles use whole words without repeating the prompt',()=>{
 const prompt='Make a to-do web app in one index.html with add, tick and delete, write a test for it with node:test, and run the tests.';
 const chat={...conversations.workspace!.conversations[0],messages:[{role:'user',content:prompt}]} as Parameters<typeof chatDisplayTitle>[0];
 assert.equal(shortCodingChatTitle(prompt),'To-do web app');
 assert.equal(chatDisplayTitle({...chat,title:prompt.slice(0,80)}),'To-do web app');
 assert.equal(chatDisplayTitle({...chat,title:prompt+' [truncated]'}),'To-do web app');
 assert.equal(chatDisplayTitle({...chat,title:'My checklist'}),'My checklist');
 assert.equal(shortCodingChatTitle('Build an extra long title description separate task'),'Extra long title description separate task');
});

test('long title row keeps its full title and its actions button',()=>{
 const html=renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} conversations={conversations} chat={({canNavigate:()=>true,canOpenNewChat:()=>true} satisfies Pick<ConversationController,'canNavigate'|'canOpenNewChat'>) as ConversationController} state={online}/>);
 const row=html.match(/<div[^>]*class="zer0-chat-organize-row[^"]*"[^>]*>[\s\S]*?Chat actions for [^"]*"/)?.[0]??'';
 assert.ok(row.includes(`title="${title}"`),'full title is available on hover and to Reduced Motion users');
 assert.ok(row.includes(`aria-label="Chat actions for ${title}"`),'actions button is rendered in the same row');
});

test('the chat list alone scrolls, with pinned navigation and no parallel Build inbox',()=>{
 const current=conversations.workspace!.conversations[0];
 const workspace={...conversations.workspace!,conversations:[current,{...current,id:'chat-2',title:'Pinned chat',pinned:true}]};
 const html=renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}}
  controller={new NavigationController()} conversations={{...conversations,workspace}} chat={({canNavigate:()=>true,canOpenNewChat:()=>true} satisfies Pick<ConversationController,'canNavigate'|'canOpenNewChat'>) as ConversationController} state={online}
  inboxTasks={[{id:'build-task',status:'merged',title:'Make something [truncated]',updatedAt:1}]}/>);
 assert.equal((html.match(/data-chat-id="chat-1"/g)??[]).length,1);
 assert.equal((html.match(/data-chat-id="chat-2"/g)??[]).length,1);
 assert.doesNotMatch(html,/data-inbox-section|\[truncated\]/);
 const scroll=html.indexOf('class="zer0-navigation-scroll"');
 assert.ok(scroll>0);
 for(const label of ['New Chat','History','Search'])assert.ok(html.indexOf(`aria-label="${label}"`)<scroll&&html.includes(`aria-label="${label}"`));
 assert.equal(decls('.zer0-navigation-scroll')['']?.overflow,'auto');
 assert.equal(decls('.zer0-conversation-shell .zer0-stage-scroll')['']?.overflow,'auto');
 assert.equal(decls('#zer0-root')['']?.overflow,'hidden');
});
test('row action menus keep library placement so they flip inside a short window (P3-S5-02)',()=>{
 // The legacy popover offset must not reach dropdown menus, or they open past the window bottom.
 assert.equal(decls('.zer0-project-menu')['']?.position,'absolute','legacy Project popover is unchanged');
 const menu=decls('.zer0-project-menu[role=menu]')['']??{};
 assert.equal(menu.position,'relative');assert.equal(menu.top,'auto');assert.equal(menu.left,'auto');
 assert.match(menu['max-height']??'',/--radix-dropdown-menu-content-available-height/);
});
