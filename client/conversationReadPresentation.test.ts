import assert from 'node:assert/strict';
import test from 'node:test';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
import {ConversationController} from '../src/zer0/state/conversationController';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {chatUnread} from '../src/zer0/navigation/chatOrganizationCommands';

test('recovered current conversation read clears only its transient lifecycle error without mutation',async()=>{
 const f=await conversationFixture();let blocked=true;const text='This operation is unavailable while a lifecycle transition is draining or validating state.';
 const client=new ConversationClient((async(url,init)=>blocked&&new URL(String(url)).pathname==='/conversations'?Response.json({ok:false,code:'ZEROOS-ORDINARY-ADMISSION-CLOSED',error:{message:text}},{status:409}):f.fetcher(url,init)) as typeof fetch),chat=new ConversationController(f.navigation,f.build,client);
 try{await chat.refresh();assert.equal(chat.getSnapshot().stale,true);assert.equal(chat.getSnapshot().error,text);blocked=false;await chat.refresh();assert.equal(chat.getSnapshot().stale,false);assert.equal(chat.getSnapshot().error,null);assert.equal(f.calls.filter(c=>c.method!=='GET').length,0);}finally{chat.dispose();f.dispose();}
});
test('failed request observation and detached late read cannot clear a read-owned error',async()=>{
 const f=await conversationFixture();let blocked=true,blockRequests=false;const client=new ConversationClient((async(url,init)=>{
  const p=new URL(String(url)).pathname;if(blocked&&p==='/conversations'||blockRequests&&p==='/ai-runtime/requests')throw Error('synthetic read unavailable');return f.fetcher(url,init);
 }) as typeof fetch),chat=new ConversationController(f.navigation,f.build,client);
 try{await chat.refresh();assert.equal(chat.getSnapshot().error,'synthetic read unavailable');blocked=false;blockRequests=true;await chat.refresh();assert.equal(chat.getSnapshot().error,'synthetic read unavailable');blockRequests=false;
  f.holdRead();const pending=chat.refresh();await new Promise(r=>setImmediate(r));chat.detach();f.releaseRead(f.workspace());await pending;assert.equal(chat.getSnapshot().error,'synthetic read unavailable');assert.equal(f.calls.filter(c=>c.method!=='GET').length,0);
 }finally{chat.dispose();f.dispose();}
});
test('read failure and later recovery preserve definite mutation refusal and uncertain outcome without replay',async()=>{
 for(const mode of ['lost','busy'] as const){const f=await conversationFixture();let blocked=false;
  const client=new ConversationClient((async(url,init)=>blocked&&new URL(String(url)).pathname==='/conversations'?Promise.reject(Error('synthetic read unavailable')):f.fetcher(url,init)) as typeof fetch),chat=new ConversationController(f.navigation,f.build,client);
  try{await chat.refresh();f.setMode(mode);f.navigation.setDraft('Build a counter');await chat.send();const before=chat.getSnapshot(),posts=f.calls.filter(c=>c.method!=='GET').length;assert.ok(before.error);assert.equal(before.phase,mode==='lost'?'uncertain':'idle');
   blocked=true;await chat.refresh();assert.equal(chat.getSnapshot().error,before.error);blocked=false;await chat.refresh();assert.equal(chat.getSnapshot().error,before.error);assert.equal(chat.getSnapshot().phase,before.phase);assert.equal(f.calls.filter(c=>c.method!=='GET').length,posts);
  }finally{chat.dispose();f.dispose();}
 }
});

async function fixture(){
 const f=await conversationFixture();f.navigation.setDraft('Hello');await f.chat.send();const id=f.chat.getSnapshot().selectedId!;f.chat.dispose();
 const row=f.workspace().conversations[0];row.readState={throughMessageId:row.messages.at(-1)!.id,forcedUnread:false};
 let fail=false;const posts:Record<string,unknown>[]=[];
 const fetcher=(async(url:RequestInfo|URL,init:RequestInit={})=>{
  if(new URL(String(url)).pathname==='/conversations/organize'){
   const body=JSON.parse(String(init.body));posts.push(body);if(fail)throw new TypeError('Lost read response');
   assert.equal(body.op,'mark-read');const current=f.workspace().conversations.find(c=>c.id===body.conversationId)!;
   assert.deepEqual(body.expectedReadState,current.readState??null);assert.equal(body.throughMessageId,current.messages.at(-1)!.id);
   const reply=await f.fetcher(url,init);current.readState={throughMessageId:body.throughMessageId,forcedUnread:false};return new Response(JSON.stringify({ok:true,data:{workspace:f.workspace()}}),{status:reply.status});
  }return f.fetcher(url,init);
 }) as typeof fetch;
 const chat=new ConversationController(f.navigation,f.build,new ConversationClient(fetcher),undefined,undefined,id);await chat.refresh();
 const append=()=>{const m={id:'visible-reply',role:'assistant' as const,content:'New canonical final answer',createdAt:3};row.messages.push(m);f.workspace().revision++;return m.id;};
 return {...f,chat,id,row,posts,append,fail:()=>{fail=true;},dispose:()=>{chat.dispose();f.dispose();}};
}

test('polling leaves new replies unread; actual visible latest reply uses exact existing mark-read once',async()=>{
 const f=await fixture();try{const messageId=f.append();await f.chat.refresh();assert.equal(chatUnread(f.row),true);assert.equal(f.posts.length,0);
 await f.chat.viewedReply(f.id,messageId);assert.equal(chatUnread(f.row),false);assert.equal(f.posts.length,1);await f.chat.viewedReply(f.id,messageId);await f.chat.refresh();assert.equal(f.posts.length,1);
 }finally{f.dispose();}
});
test('explicit unread survives polling and current-view observation until a deliberate revisit',async()=>{
 const f=await fixture();try{f.row.readState!.forcedUnread=true;await f.chat.refresh();const messageId=f.row.messages.at(-1)!.id;await f.chat.viewedReply(f.id,messageId);assert.equal(f.posts.length,0);assert.equal(chatUnread(f.row),true);
 await f.chat.select(f.id);await f.chat.viewedReply(f.id,messageId);assert.equal(f.posts.length,1);assert.equal(chatUnread(f.row),false);
 }finally{f.dispose();}
});
test('detached, wrong target, stale message and unconfirmed organization never mark read',async()=>{
 const f=await fixture();try{const m=f.append();await f.chat.refresh();await f.chat.viewedReply('different-chat',m);await f.chat.viewedReply(f.id,'old-message');f.chat.detach();await f.chat.viewedReply(f.id,m);assert.equal(f.posts.length,0);
 f.chat.attach();await f.chat.refresh();f.fail();await f.chat.viewedReply(f.id,m);assert.equal(f.posts.length,1);assert.equal(f.chat.getSnapshot().organizationUncertain,true);await f.chat.refresh();await f.chat.viewedReply(f.id,m);assert.equal(f.posts.length,1,'lost read-state response is not replayed');
 }finally{f.dispose();}
});

test('a completed deliberate visit cannot clear a later explicit unread from another pane',async()=>{
 const f=await fixture();try{const m=f.row.messages.at(-1)!.id;await f.chat.select(f.id);await f.chat.viewedReply(f.id,m);assert.equal(f.posts.length,0);
 f.row.readState!.forcedUnread=true;await f.chat.refresh();await f.chat.viewedReply(f.id,m);assert.equal(f.posts.length,0);assert.equal(chatUnread(f.row),true);
 }finally{f.dispose();}
});

test('revisit is bound to observed forced-unread state; a later unread cannot use an offscreen selection',async()=>{
 const f=await fixture();try{const m=f.row.messages.at(-1)!.id;await f.chat.select(f.id);f.row.readState!.forcedUnread=true;await f.chat.refresh();await f.chat.viewedReply(f.id,m);assert.equal(f.posts.length,0);
 await f.chat.openView(f.id);await f.chat.viewedReply(f.id,m);assert.equal(f.posts.length,1);
 }finally{f.dispose();}
});
