/** Synthetic-only browser fixture: no local product fetch, native provider or model. */
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ZER0Shell} from '../../src/zer0/ZER0Shell';
import {TaskController} from '../../src/zer0/state/taskController';
import {ConnectionClient} from '../../src/zer0/api/connection';
import {conversationFixture,conversationView} from './zer0ConversationFixture';
import {APPEARANCES,appearanceVariables} from '../../src/lib/zeroos/appearance';
import '../../src/zer0/styles.css';
const params=new URLSearchParams(location.search);
const appearance=APPEARANCES.find(a=>a.id===(params.get('appearance')??'graphite'))??APPEARANCES[0],mode=params.get('theme')==='light'?'light':'dark';
for(const [key,value] of Object.entries(appearanceVariables(appearance.id)))document.documentElement.style.setProperty(key,value);
document.documentElement.dataset.theme=mode;
const f=await conversationFixture();
// Only the closed fixture transport handles requests. Unknown routes refuse locally.
const native=window as Window&{webkit?:unknown};delete native.webkit;
const original=window.fetch;window.fetch=async()=>{throw new Error('Visual fixture forbids product/network requests.');};
const readiness=new ConnectionClient((async(url)=>new Response(JSON.stringify(String(url).endsWith('/status')?{model:'Synthetic local model',runtime:'Fixture runtime',state:'ready',loaded:true}:{ok:true,data:{coding:{model:'Synthetic local model',loaded:true}}}))) as typeof fetch);
const task=new TaskController(f.navigation,undefined,undefined,readiness);
await task.refreshReadiness();
const state=params.get('state')??'empty';
if(state!=='empty'){
 f.navigation.setDraft(['chat','readability'].includes(state)?'## Literal Owner text':'Build a counter app');await f.chat.send();
 if(!['chat','consent','readability'].includes(state)){await f.chat.approve({name:'Counter'});if(state==='failed')f.setHead(conversationView('task-1',{status:'failed',bindingDigest:null,finalSummary:'All tests passed.',draft:{id:'draft-1',revision:1,conversationId:f.chat.getSnapshot().selectedId!,access:'user',headId:'task-1'}}));await f.build.refresh();}
}
if(state==='readability'){const c=f.workspace().conversations[0];c.messages[1].content='## A readable answer\n\n**Verified source** and _model inference_ stay distinct.\n\n- A concise explanation\n- A retained draft\n\n```html\n<button onclick="alert(1)">Inert source</button>\n```\n\n'+Array.from({length:16},(_,i)=>'### Section '+(i+1)+'\nRead this paragraph without losing your place. The transcript does not move for background polls.\n').join('\n');await f.chat.refresh();}
Object.assign(window,{__P2_FIXTURE__:f});
createRoot(document.getElementById('zer0-root')!).render(<>{params.has('proof')&&<button style={{position:'fixed',bottom:2,left:2,zIndex:100}} onClick={()=>{const c=f.workspace().conversations[0];c.messages.push({id:crypto.randomUUID(),role:'assistant',content:'New synthetic reply '+c.messages.length,createdAt:Date.now()});void f.chat.refresh();}}>Append synthetic reply</button>}<ZER0Shell controller={f.navigation} taskController={task} conversationController={f.chat} buildController={f.build}/></>);
window.addEventListener('beforeunload',()=>{window.fetch=original;f.dispose();});
