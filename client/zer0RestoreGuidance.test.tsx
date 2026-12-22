import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
import type {ConversationController,ConversationState} from '../src/zer0/state/conversationController';

/** RESTORE-GUIDANCE-01: ZER0's Recently Deleted Restore explains the clock and the 30-day limit; other refusals keep their text. */
const ZER0_CLOCK='Restore is paused because the clock on this computer hasn’t been confirmed since zeroOS last started. The Admin can confirm it in zeroOS in the browser: System → Recovery → Review current time, while zeroOS is running. Then restore again.';
const EXPIRED='This chat was deleted more than 30 days ago. Its recovery period has ended, so it can’t be restored and is waiting to be permanently deleted.';
const now=Date.now();
function sidebar(organizationError:string|null){
 const conversations={experienceForNew:'zer0',phase:'idle',selectedId:null,stale:false,organizationError,
  workspace:{schemaVersion:5,access:'user',revision:9,currentId:'',savedAt:1,
   organization:{version:1,revision:4,sort:'recent',sections:[],projectPlacements:[]},
   conversations:[{id:'gone',title:'Old plan',experience:'zer0',createdAt:1,updatedAt:1,state:'deleted',deletedAt:now,purgeAfter:now+86_400_000,messages:[]}]}} as unknown as ConversationState;
 return renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} conversations={conversations} chat={({canNavigate:()=>true,canOpenNewChat:()=>true} satisfies Pick<ConversationController,'canNavigate'|'canOpenNewChat'>) as ConversationController}/>)
  .replace(/&#x27;/g,'\'').replace(/&amp;/g,'&');
}
const alert=(html:string)=>[...html.matchAll(/<p role="alert">([^<]*)<\/p>/g)].map(m=>m[1]);

test('clock refusal: ZER0 says where the Mac admin confirms it, instead of a Recently Deleted control that does not exist',()=>{
 const html=sidebar('Confirm the computer clock in Recently Deleted before deciding recovery expiry.');
 assert.match(html,/Recently Deleted/);assert.match(html,/>Restore</);
 assert.deepEqual(alert(html),[ZER0_CLOCK]);
});

test('expired chat: ZER0 explains the 30-day recovery limit',()=>{
 assert.deepEqual(alert(sidebar('Recovery deadline passed; pending permanent deletion.')),[EXPIRED]);
});

test('other refusals, including a stale workspace, keep their exact text',()=>{
 for(const message of['This workspace changed on the server. Export your unsaved copy before loading the server version.',
  'Restore the parent Project explicitly before changing this chat.','Linked Coding work is active.','Chat lifecycle unavailable. Read current history first.',
  'Recovery deadline passed','Confirm the Mac clock'])
  assert.deepEqual(alert(sidebar(message)),[message]);
 assert.deepEqual(alert(sidebar(null)),[]);
});

test('the Project-chat Delete guidance still applies alongside Restore guidance',()=>{
 assert.deepEqual(alert(sidebar('Project chats require a reviewed Project transition.')),
  ['This chat belongs to a project. To delete it, open the chat’s ⋯ menu and choose Project › Standalone. Then open ⋯ again and choose Delete.']);
});
