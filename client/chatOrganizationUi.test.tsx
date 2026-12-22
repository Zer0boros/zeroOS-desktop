import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
import type {ConversationController,ConversationState} from '../src/zer0/state/conversationController';

test('integrated sidebar retains section chats in simplified stable-ID lists with one actions menu',()=>{
 const conversations={experienceForNew:'zer0',phase:'idle',selectedId:'chat-1',stale:false,
  workspace:{schemaVersion:5,access:'user',revision:9,currentId:'chat-1',savedAt:1,
   organization:{version:1,revision:4,sort:'manual',sections:[{id:'work',name:'Work',order:0}],projectPlacements:[{projectId:'project-1',pinned:false,sectionId:'work',order:0}]},
   conversations:[{id:'chat-1',title:'Progress 17',experience:'zer0',createdAt:1,updatedAt:1,sectionId:'work',sortOrder:0,messages:[]}]}} as ConversationState;
 const html=renderToStaticMarkup(<NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} conversations={conversations} chat={({canNavigate:()=>true,canOpenNewChat:()=>true} satisfies Pick<ConversationController,'canNavigate'|'canOpenNewChat'>) as ConversationController}/>);
 assert.match(html,/aria-label="Recents"/);
 assert.match(html,/aria-label="Chat actions for Progress 17"/);
 assert.match(html,/data-chat-id="chat-1"/);
 assert.doesNotMatch(html,/data-section-id="work"/);
 assert.equal(conversations.workspace!.conversations[0].sectionId,"work");
 assert.match(html,/Progress 17/);
});
