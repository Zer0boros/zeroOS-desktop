/** Browser-only controlled state fixture. This entry is excluded from shipping frontend inputs. */
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Sidebar} from '../../src/components/zeroos/Sidebar';
import {TopBar} from '../../src/components/zeroos/TopBar';
import {ChatPane} from '../../src/components/zeroos/ChatPane';
import {UsersAccessWorkspace} from '../../src/components/zeroos/users-access/UsersAccessWorkspace';
import {TooltipProvider} from '../../src/components/ui/tooltip';
import {useZeroOS} from '../../src/lib/zeroos/store';
import {conversationDurability} from '../../src/lib/zeroos/conversationApi';
import {chatRequestView} from '../../src/lib/zeroos/chatRequest';
import {initialProduct05ChatState,reduceProduct05Chat} from '../../src/lib/zeroos/product05ChatState';
const response=()=>Promise.resolve(new Response(JSON.stringify({ok:true,data:{status:'unavailable',state:'disabled'}}),{headers:{'Content-Type':'application/json'}}));globalThis.fetch=response;
const row={id:'browser-fixture',title:'Browser fixture',createdAt:1,updatedAt:1,experience:'zeroos',messages:[]};
const workspace={schemaVersion:7,access:'user',revision:1,currentId:row.id,conversations:[row],savedAt:1};
await conversationDurability.resolve('user',async()=>workspace as never);
useZeroOS.setState({access:'user',localSeat:true,hydrated:true,lifecycle:'ready',nav:'chat',currentId:row.id,conversations:[row] as never,projects:[],capability:'auto'});
let view=chatRequestView.get();const observers=new Set<()=>void>();chatRequestView.get=()=>view;chatRequestView.subscribe=f=>{observers.add(f);return()=>{observers.delete(f);};};
const root=createRoot(document.getElementById('app')!);let surface='chat';
function render(){root.render(<TooltipProvider><div style={{display:'flex',height:'100dvh',overflow:'hidden'}}><aside style={{width:272,flexShrink:0}}><Sidebar/></aside><main style={{flex:1,minWidth:0,display:'flex',flexDirection:'column'}}><TopBar onMenu={()=>{}}/>{surface==='chat'?<ChatPane/>:<div style={{overflow:'auto',padding:24}}><UsersAccessWorkspace localSession="unavailable"/></div>}</main></div></TooltipProvider>);}
const origin={id:'browser-request',access:'user' as const,conversationId:row.id,userMessageId:'question',mode:'chat' as const,capability:'chat' as const};
Object.assign(window,{__desktopFixture:{theme(value:string){document.documentElement.dataset.theme=value;useZeroOS.setState({theme:value as never});},surface(value:string){surface=value;render();},phase(value:string){useZeroOS.setState({sending:value!=='idle'});let state=initialProduct05ChatState;if(value!=='idle'){state=reduceProduct05Chat(state,{type:'SEND_STARTED',origin});if(value!=='sending')state=reduceProduct05Chat(state,{type:'SNAPSHOT_OBSERVED',origin,snapshot:{origin,status:'running'} as never});if(value==='stopping')state=reduceProduct05Chat(state,{type:'STOP_REQUESTED',origin});}view={...view,active:value==='idle'?null:origin,stopAvailable:value==='working'||value==='stopping',chat05:state};observers.forEach(f=>f());},saved(reason:string){const messages=reason==='empty'?[]:[{id:'question',role:'user',content:'A synthetic question',createdAt:1},{id:'answer',role:'assistant',content:'A saved synthetic answer.',createdAt:2,...(reason==='length'||reason==='eos'?{completionReason:reason}:{})}];useZeroOS.setState({conversations:[{...row,messages}] as never});}}});render();
