import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ConversationViews} from '../src/zer0/ConversationViews';
import {parseConversationOpen} from '../src/zer0/viewIdentity';
import {harness,elements} from './phase2dUiHarness';
import {conversationFixture} from './fixtures/zer0ConversationFixture';

test('conversation opens are closed identity data, never navigation or capabilities',()=>{
 assert.deepEqual(parseConversationOpen({version:1,access:'user',conversationId:'legacy / # id'}),{version:1,access:'user',conversationId:'legacy / # id'});
 for(const value of [null,{version:2,access:'user',conversationId:'x'},{version:1,access:'root',conversationId:'x'},{version:1,access:'user',conversationId:''},{version:1,access:'user',conversationId:'x',url:'file:///etc/passwd'},{version:1,access:'user',conversationId:'\0'},{version:1,access:'user',conversationId:'x'.repeat(201)}])assert.equal(parseConversationOpen(value),null);
});
test('rendered pane actions focus, bound two retained views and close/reopen without cloning state',()=>{
 const h=harness(()=>ConversationViews());try{
 let tree=h.render();let shells=elements(tree).filter(e=>typeof e.props==='object'&&'onOpenSplit' in e.props);assert.equal(shells.length,1);
 const first=shells[0] as React.ReactElement<any>;first.props.onOpenSplit({version:1,access:'user',conversationId:'c1'});
 tree=h.render();shells=elements(tree).filter(e=>'onOpenSplit' in e.props);assert.equal(shells.length,2);assert.equal((shells[1] as any).props.initialOpen.conversationId,'c1');assert.equal((shells[0] as any).props.focused,false);assert.equal((shells[1] as any).props.focused,true);
 const close=elements(tree).find(e=>e.props['aria-label']==='Close pane 2')!;close.props.onClick!();tree=h.render();shells=elements(tree).filter(e=>'onOpenSplit' in e.props);assert.equal(shells.length,2);assert.equal((shells[1] as any).props.visible,false);
 (shells[0] as any).props.onOpenSplit({version:1,access:'user',conversationId:'c1'});shells=elements(h.render()).filter(e=>'onOpenSplit' in e.props);assert.equal(shells.length,2);assert.equal((shells[1] as any).props.initialOpen.conversationId,'c1','retained pane reopens untouched');
 const html=renderToStaticMarkup(<ConversationViews/>);assert.match(html,/Conversation views/);assert.doesNotMatch(html,/Fork/);
 }finally{h.restore();}
});
test('detaching a view invalidates attachment reads and stale GET without cancelling or sending',async()=>{
 const f=await conversationFixture();try{
 f.navigation.setDraft('retained');const identity=f.chat.attachmentDraftIdentity();f.holdRead();const pending=f.chat.refresh();f.chat.dispose();assert.throws(()=>f.chat.appendSelectedAttachments(identity,[]));f.releaseRead({...structuredClone(f.workspace()),currentId:'stale'});await pending;
 assert.equal(f.navigation.getSnapshot().draft,'retained');assert.equal(f.calls.filter(c=>c.method==='POST').length,0);f.chat.attach();await f.chat.refresh();assert.equal(f.navigation.getSnapshot().draft,'retained');
 }finally{f.dispose();}
});

test('two view drafts/attachments and Stop owners remain independent; detached in-flight Send settles without replay',async()=>{
 const a=await conversationFixture(),b=await conversationFixture();try{
 a.navigation.setDraft('Hello A');await a.chat.send();b.navigation.setDraft('Hello B');await b.chat.send();
 const ac=a.chat.getSnapshot().selectedId!,bc=b.chat.getSnapshot().selectedId!;
 const doc={id:'doc',name:'note.md',kind:'file' as const,dataUrl:'data:text/markdown;base64,eA=='};
 a.navigation.setDraft('A unsent');a.chat.setAttachments([doc]);b.navigation.setDraft('B unsent');assert.equal(b.chat.getSnapshot().attachments.length,0);
 a.setRequests([{origin:{id:'a-run',access:'user',conversationId:ac,userMessageId:'a-m',capability:'chat',mode:'chat'},status:'running'}]);b.setRequests([{origin:{id:'b-run',access:'user',conversationId:bc,userMessageId:'b-m',capability:'chat',mode:'chat'},status:'running'}]);await Promise.all([a.chat.refresh(),b.chat.refresh()]);
 assert.equal(a.chat.stopTarget()?.requestId,'a-run');assert.equal(b.chat.stopTarget()?.requestId,'b-run');await b.chat.stop();assert.equal(a.calls.filter(c=>c.path==='/ai-runtime/cancel').length,0);assert.equal(b.calls.find(c=>c.path==='/ai-runtime/cancel')!.body.requestId,'b-run');
 a.setRequests([]);await a.chat.refresh();a.chat.setAttachments([]);a.setMode('deferred');a.navigation.setDraft('Hello in flight');const pending=a.chat.send();for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));assert.equal(a.chat.getSnapshot().phase,'routing');a.chat.detach();a.release();await pending;assert.equal(a.chat.getSnapshot().phase,'idle');const posts=a.calls.filter(c=>c.method==='POST').length;a.chat.attach();await a.chat.refresh();assert.equal(a.calls.filter(c=>c.method==='POST').length,posts);
 }finally{a.dispose();b.dispose();}
});

test('explicit view-open selects verified canonical chat once, preserves both chat drafts and refuses detached/unknown targets without POST',async()=>{
 const f=await conversationFixture();try{
 f.navigation.setDraft('Hello first');await f.chat.send();const first=f.chat.getSnapshot().selectedId!;f.navigation.setDraft('First unsent');await f.chat.newChat();f.navigation.setDraft('Hello second');await f.chat.send();const second=f.chat.getSnapshot().selectedId!;f.navigation.setDraft('Second unsent');const posts=f.calls.filter(c=>c.method==='POST').length;
 await f.chat.openView(first);assert.equal(f.chat.getSnapshot().selectedId,first);assert.equal(f.navigation.getSnapshot().draft,'First unsent');await f.chat.openView(second);assert.equal(f.navigation.getSnapshot().draft,'Second unsent');
 f.chat.detach();await f.chat.openView(first);assert.equal(f.chat.getSnapshot().selectedId,second);f.chat.attach();await f.chat.refresh();await f.chat.openView('missing');assert.equal(f.chat.getSnapshot().selectedId,second);assert.match(f.chat.getSnapshot().notice??'',/unavailable/);assert.equal(f.calls.filter(c=>c.method==='POST').length,posts);
 }finally{f.dispose();}
});

test('losing admission after canonical publication retains its exact text/attachment copy and never replays on refresh',async()=>{
 const f=await conversationFixture();try{
 const doc={id:'doc',name:'note.md',kind:'file' as const,dataUrl:'data:text/markdown;base64,eA=='};f.setMode('busy');f.navigation.setDraft('Hello from losing view');f.chat.setAttachments([doc]);await f.chat.send();assert.equal(f.chat.getSnapshot().phase,'idle');assert.match(f.chat.getSnapshot().error??'',/busy/);assert.equal(f.workspace().conversations[0].messages[0].content,'Hello from losing view');
 assert.equal(f.navigation.getSnapshot().draft,'Hello from losing view');assert.deepEqual(f.chat.getSnapshot().attachments,[doc]);const count=f.calls.filter(c=>c.method==='POST').length;await f.chat.refresh();await f.chat.refresh();assert.equal(f.calls.filter(c=>c.method==='POST').length,count);
 }finally{f.dispose();}
});
