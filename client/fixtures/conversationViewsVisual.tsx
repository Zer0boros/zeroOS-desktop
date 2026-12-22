/** Disposable renderer only: shared in-memory transport, no model/native/product service. */
import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ConversationViews} from '../../src/zer0/ConversationViews';
import {conversationFixture} from './zer0ConversationFixture';
import {appearanceVariables} from '../../src/lib/zeroos/appearance';
import '../../src/zer0/styles.css';
const f=await conversationFixture();f.chat.setExperience('zeroos');f.navigation.setDraft('Hello');await f.chat.send();
f.workspace().conversations[0].messages[1].content='## Shared canonical history\n\nEvery pane views this same conversation. Draft text and selected panels remain local.\n\n'+Array.from({length:20},(_,i)=>`### Section ${i+1}\nKeep your place while another view changes.\n`).join('\n');
for(const [key,value] of Object.entries(appearanceVariables('graphite')))document.documentElement.style.setProperty(key,value);document.documentElement.dataset.theme='dark';
f.chat.newChat();f.navigation.setDraft('Second chat');await f.chat.send();
window.fetch=f.fetcher;
(window as Window&{__ZER0_CONVERSATION_OPEN__?:unknown}).__ZER0_CONVERSATION_OPEN__={version:1,access:'user',conversationId:f.workspace().conversations[0].id};
const baseline=f.calls.filter(c=>c.method==='POST').length;
function Effects(){const [,tick]=useState(0);useEffect(()=>{const timer=setInterval(()=>tick(v=>v+1),250);return()=>clearInterval(timer);},[]);const posts=f.calls.filter(c=>c.method==='POST').slice(baseline);return <output id="fixture-effects">{JSON.stringify({posts:posts.map(p=>({path:p.path,requestId:p.body.requestId})),conversationCount:f.workspace().conversations.length})}</output>;}
Object.assign(window,{__VIEWS_FIXTURE__:f});
createRoot(document.getElementById('zer0-root')!).render(<><div style={{position:'fixed',bottom:0,right:0,zIndex:100,fontSize:10}} aria-label="Renderer controls"><Effects/><button onClick={()=>f.setRequests([{origin:{id:'synthetic-second-stop',access:'user',conversationId:f.workspace().conversations[1].id,userMessageId:'synthetic',capability:'chat',mode:'chat'},status:'running'}])}>Activate synthetic second Chat</button><button onClick={()=>window.dispatchEvent(new CustomEvent('zer0:view-visibility',{detail:{visible:false}}))}>Detach fixture views</button><button onClick={()=>window.dispatchEvent(new CustomEvent('zer0:view-visibility',{detail:{visible:true}}))}>Reattach fixture views</button></div><ConversationViews/></>);
