/**
 * B12 Screens inbox UX half: left-list grouped by state.
 * Design ACCEPT: Needs you · Working · Queued · Ready · Recent; hide empty;
 * error "Inbox isn't working. Contact your Admin."; no badges; no next-step buttons.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {INBOX_COPY,INBOX_SECTION_ORDER} from '../src/zer0/navigation/inboxCopy';
import {groupInboxTasks,inboxBucket,type InboxTaskRow} from '../src/zer0/navigation/inboxGroups';
import {InboxList} from '../src/zer0/navigation/InboxList';
import {NavigationSidebar} from '../src/zer0/navigation/NavigationSidebar';
import {ConversationOrganizer,sidebarChats} from '../src/zer0/navigation/ConversationOrganizer';
import type {BuildStatus} from '../shared/buildObservation';

const row=(id:string,status:BuildStatus,updatedAt:number,title?:string):InboxTaskRow=>({
  id,status,updatedAt,title:title??id,
});

test('B12: Design copy — section order, Needs you spelling, Admin error, no Mac words',()=>{
  assert.deepEqual([...INBOX_SECTION_ORDER],['needsYou','working','queued','ready','recent']);
  assert.equal(INBOX_COPY.sections.needsYou,'Needs you');
  assert.equal(INBOX_COPY.sections.working,'Working');
  assert.equal(INBOX_COPY.sections.queued,'Queued');
  assert.equal(INBOX_COPY.sections.ready,'Ready');
  assert.equal(INBOX_COPY.sections.recent,'Recent');
  assert.equal(INBOX_COPY.error,"Inbox isn't working. Contact your Admin.");
  const blob=JSON.stringify(INBOX_COPY);
  assert.doesNotMatch(blob,/Mac|macOS|iPhone|device|Owner|Studio|zeroos\.app/i);
});

test('B12: inboxBucket maps BuildStatus to five groups',()=>{
  assert.equal(inboxBucket('needs_you'),'needsYou');
  assert.equal(inboxBucket('queued'),'queued');
  for(const s of ['preparing','generating','applying','testing'] as BuildStatus[]){
    assert.equal(inboxBucket(s),'working',s);
  }
  assert.equal(inboxBucket('review_ready'),'ready');
  assert.equal(inboxBucket('approved'),'ready');
  for(const s of ['merged','cancelled','failed','discarded','rejected'] as BuildStatus[]){
    assert.equal(inboxBucket(s),'recent',s);
  }
});

test('B12: groupInboxTasks order, hide empty, newest-first within section',()=>{
  const sections=groupInboxTasks([
    row('r1','merged',10),
    row('w2','generating',30),
    row('n1','needs_you',40),
    row('q1','queued',20),
    row('w1','preparing',50),
    row('rdy','review_ready',15),
    row('r0','failed',5),
  ]);
  assert.deepEqual(sections.map(s=>s.key),['needsYou','working','queued','ready','recent']);
  assert.deepEqual(sections.map(s=>s.label),['Needs you','Working','Queued','Ready','Recent']);
  assert.deepEqual(sections.find(s=>s.key==='working')!.tasks.map(t=>t.id),['w1','w2']);
  assert.deepEqual(sections.find(s=>s.key==='recent')!.tasks.map(t=>t.id),['r1','r0']);

  const onlyReady=groupInboxTasks([row('a','approved',1)]);
  assert.deepEqual(onlyReady.map(s=>s.key),['ready']);
  assert.equal(groupInboxTasks([]).length,0);
});

test('B12: InboxList hides empty headers; shows Design error not raw; no badges/next-step',()=>{
  const mixed=renderToStaticMarkup(<InboxList tasks={[row('n','needs_you',1,'Pause'),row('q','queued',2,'Wait')]} selectedId="n"/>);
  assert.match(mixed,/aria-label="Inbox"/);
  assert.match(mixed,/data-inbox-section="needsYou"/);
  assert.match(mixed,/>Needs you</);
  assert.match(mixed,/data-inbox-section="queued"/);
  assert.doesNotMatch(mixed,/data-inbox-section="working"/);
  assert.doesNotMatch(mixed,/data-inbox-section="ready"/);
  assert.doesNotMatch(mixed,/data-inbox-section="recent"/);
  assert.match(mixed,/aria-current="page"/);
  assert.doesNotMatch(mixed,/badge|Badge|tries left|next step|Continue with/i);
  assert.doesNotMatch(mixed,/Mac|iPhone|Owner|Studio/i);

  const empty=renderToStaticMarkup(<InboxList tasks={[]}/>);
  assert.equal(empty,'','empty inbox with no error renders nothing');

  const err=renderToStaticMarkup(<InboxList tasks={[]} error="raw catalog boom from server"/>);
  assert.match(err,/Inbox isn(?:'|&#x27;)t working\. Contact your Admin\./);
  assert.doesNotMatch(err,/raw catalog boom/);
});

test('B12: NavigationSidebar renders inbox groups in the task-only view',()=>{
  const tasks=[row('n','needs_you',3,'Need'),row('w','generating',2,'Work'),row('done','merged',1,'Done')];
  const withChat=renderToStaticMarkup(
    <NavigationSidebar
      compact={false}
      overlay={false}
      onToggle={()=>{}}
      conversationShell
      inboxTasks={tasks}
      inboxSelectedId="n"
    />,
  );
  assert.doesNotMatch(withChat,/aria-label="Inbox"|data-inbox-section/);
  assert.doesNotMatch(withChat,/Recent Tasks/);

  const noChat=renderToStaticMarkup(
    <NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} inboxTasks={tasks} inboxError="x"/>,
  );
  assert.match(noChat,/Inbox isn(?:'|&#x27;)t working\. Contact your Admin\./);
  assert.match(noChat,/data-inbox-section="needsYou"/);
  assert.match(noChat,/data-inbox-section="working"/);
  assert.match(noChat,/data-inbox-section="recent"/);
  assert.doesNotMatch(noChat,/data-inbox-section="queued"/);
  assert.doesNotMatch(noChat,/Recent Tasks/);
});

test('B12: ConversationOrganizer still exports sidebarChats; inbox copy available beside organizer',()=>{
  assert.equal(typeof sidebarChats,'function');
  assert.equal(INBOX_COPY.sections.needsYou,'Needs you');
  // Organizer source must not gain Mac/product banned words in new inbox strings (copy module).
  assert.equal(typeof ConversationOrganizer,'function');
});
