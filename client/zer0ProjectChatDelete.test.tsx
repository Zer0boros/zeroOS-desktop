import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ConversationRefusal} from '../src/zer0/api/conversationClient';
import {
 CHAT_DELETE_DESCRIPTION,PROJECT_CHAT_DELETE_GUIDANCE,PROJECT_MEMBER_DELETE_REFUSAL,
 ChatDeleteActions,chatDeleteDescription,chatDeleteMessage,confirmChatDelete,
} from '../src/zer0/navigation/chatDeleteGuidance';

/** ZER0-PROJECT-CHAT-DELETE-01: a Project chat's Delete explains the supported path and sends nothing. */
const owner='This chat belongs to a project. To delete it, open the chat’s ⋯ menu and choose Project › Standalone. Then open ⋯ again and choose Delete.';
const member={id:'chat-member',projectId:'project-1'},standalone={id:'chat-standalone'};

test('Owner copy is exact and standalone copy is unchanged',()=>{
 assert.equal(PROJECT_CHAT_DELETE_GUIDANCE,owner);
 assert.equal(chatDeleteDescription(true),owner);
 assert.equal(chatDeleteDescription(false),CHAT_DELETE_DESCRIPTION);
 assert.equal(CHAT_DELETE_DESCRIPTION,'Move this chat to Recently Deleted. This is recoverable Delete, not permanent deletion. Existing live-work protections still apply.');
});

test('Project chat dialog offers Close as its only action',()=>{
 const html=renderToStaticMarkup(<ChatDeleteActions guidance blocked={false} unsavedReply={false} error={null} onConfirm={()=>{}} onClose={()=>{}}/>);
 assert.equal((html.match(/<button/g)??[]).length,1);
 assert.match(html,/>Close<\/button>/);
 assert.doesNotMatch(html,/Confirm Delete|Cancel/);
});

test('Standalone dialog keeps Confirm Delete and Cancel',()=>{
 const html=renderToStaticMarkup(<ChatDeleteActions guidance={false} blocked={false} unsavedReply={false} error={null} onConfirm={()=>{}} onClose={()=>{}}/>);
 assert.match(html,/>Confirm Delete<\/button>/);
 assert.match(html,/>Cancel<\/button>/);
 assert.doesNotMatch(html,/>Close<\/button>/);
 const unsaved=renderToStaticMarkup(<ChatDeleteActions guidance={false} blocked={false} unsavedReply error={null} onConfirm={()=>{}} onClose={()=>{}}/>);
 assert.match(unsaved,/Save a copy if needed, then dismiss the unsaved reply before deleting this chat\./);
 assert.match(unsaved,/<button disabled="">Confirm Delete<\/button>/);
 const failed=renderToStaticMarkup(<ChatDeleteActions guidance={false} blocked={false} unsavedReply={false} error="Linked Coding work is active." onConfirm={()=>{}} onClose={()=>{}}/>);
 assert.match(failed,/role="alert">Linked Coding work is active\.</);
});

test('known Project chat sends no delete request',async()=>{
 const calls:unknown[]=[];
 const outcome=await confirmChatDelete(member,async(...args)=>{calls.push(args);});
 assert.deepEqual(outcome,{kind:'guidance'});
 assert.equal(calls.length,0);
});

test('standalone chat sends exactly one delete request as before',async()=>{
 const calls:unknown[][]=[];
 const outcome=await confirmChatDelete(standalone,async(...args)=>{calls.push(args);});
 assert.deepEqual(outcome,{kind:'deleted'});
 assert.deepEqual(calls,[['chat-standalone','deleted',null]]);
});

test('membership race: only the exact Project-member refusal becomes the guidance',async()=>{
 const raced=await confirmChatDelete(standalone,async()=>{throw new ConversationRefusal(PROJECT_MEMBER_DELETE_REFUSAL,true);});
 assert.deepEqual(raced,{kind:'guidance'});
 assert.equal(chatDeleteMessage(PROJECT_MEMBER_DELETE_REFUSAL),owner);
 for(const unrelated of['Linked Coding work is active; finish or stop it first.','An active reply must finish before changing this chat\'s lifecycle.',
  'Project membership changed; refresh the selected members.','Chat lifecycle unavailable. Read current history first.','Project chats require a reviewed Project transition',
  'Conversation source unavailable.']){
  const outcome=await confirmChatDelete(standalone,async()=>{throw new ConversationRefusal(unrelated,true);});
  assert.deepEqual(outcome,{kind:'error',message:unrelated});
  assert.equal(chatDeleteMessage(unrelated),unrelated);
 }
 assert.deepEqual(await confirmChatDelete(standalone,async()=>{throw 'opaque';}),{kind:'error',message:'Delete unavailable.'});
 assert.equal(chatDeleteMessage(null),null);
});
