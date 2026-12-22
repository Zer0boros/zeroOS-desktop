import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {NavigationSidebar} from '../../src/zer0/navigation/NavigationSidebar';
import type {ConversationController,ConversationState} from '../../src/zer0/state/conversationController';
import type {WorkspacePayload} from '../../src/lib/zeroos/conversationDurability';
import '../../src/styles.css';
import '../../src/zer0/styles.css';
import './run41Interactive.css';

const projects=[{id:'project-1',name:'zeroOS',note:'',state:'active'},{id:'project-2',name:'Writing',note:'',state:'active'}];
const originalFetch=globalThis.fetch;
const interactionEvents:string[]=[];
for(const type of ['pointerdown','pointermove','pointerup','dragstart','dragover','drop','dragend'])document.addEventListener(type,event=>{
 const target=event.target instanceof Element?event.target.closest('[data-chat-id],[data-project-id],[data-section-id]'):null;
 interactionEvents.push(`${type}:${target?.getAttribute('data-chat-id')??target?.getAttribute('data-project-id')??target?.getAttribute('data-section-id')??'other'}@${Math.round((event as MouseEvent).clientX)},${Math.round((event as MouseEvent).clientY)}`);
 const output=document.getElementById('run41-events');if(output)output.textContent=interactionEvents.slice(-12).join(' | ');
});
globalThis.fetch=(async(input,init)=>{
 const url=new URL(String(input));if(url.pathname==='/projects')return new Response(JSON.stringify({ok:true,data:{revision:1,projects}}),{headers:{'Content-Type':'application/json'}});
 return originalFetch(input,init);
}) as typeof fetch;
const initial:WorkspacePayload={schemaVersion:5,access:'user',revision:1,currentId:'chat-a',savedAt:1,
 organization:{version:1,revision:0,sort:'recent',sections:[{id:'work',name:'Work',order:0}],projectPlacements:[{projectId:'project-1',pinned:false,sectionId:'work',order:0},{projectId:'project-2',pinned:false,sectionId:null,order:1}]},
 conversations:[
  {id:'chat-a',title:'Progress 17',experience:'zer0',createdAt:1,updatedAt:4,sectionId:null,messages:[{id:'a',role:'user',content:'Hi',createdAt:1}]},
  {id:'chat-b',title:'Progress 16',experience:'zer0',createdAt:2,updatedAt:3,sectionId:null,messages:[]},
  {id:'chat-c',title:'Research notes',experience:'zeroos',createdAt:3,updatedAt:2,sectionId:'work',messages:[]},
 ]};
const calls:{args:Record<string,unknown>;sourceRevision:number}[]=[];
function App(){const [workspace,setWorkspace]=useState(initial),[selectedId,setSelectedId]=useState('chat-a');
 const state={workspace,selectedId,stale:false,phase:'idle',experienceForNew:'zer0',organizationPending:false,organizationError:null,organizationUncertain:false} as ConversationState;
 const chat={
  organize:async(args:Record<string,unknown>,sourceRevision:number)=>{if(sourceRevision!==workspace.organization!.revision)throw Error('Stale organization revision.');calls.push({args,sourceRevision});
   const next=structuredClone(workspace),org=next.organization!,id=String(args.conversationId??''),row=next.conversations.find(c=>c.id===id);
   if(args.op==='set-project'&&row){if(args.projectId===null)delete row.projectId;else row.projectId=String(args.projectId);}
   if(args.op==='move'&&row){row.sectionId=args.sectionId as string|null;org.sort='manual';const others=next.conversations.filter(c=>c.id!==id&&c.sectionId===row.sectionId&&c.projectId===row.projectId&&!!c.pinned===!!row.pinned);const before=others.findIndex(c=>c.id===args.beforeId);const ordered=others;ordered.splice(before<0?ordered.length:before,0,row);ordered.forEach((c,i)=>c.sortOrder=i);}
   if(args.op==='rename-chat'&&row)row.title=String(args.title);
   if(args.op==='pin'&&row)row.pinned=Boolean(args.pinned);
   if(args.op==='mark-unread'&&row)row.readState={throughMessageId:null,forcedUnread:true};
   if(args.op==='mark-read'&&row)row.readState={throughMessageId:args.throughMessageId as string|null,forcedUnread:false};
   if(args.op==='create-section')org.sections.push({id:'section-'+org.sections.length,name:String(args.name),order:org.sections.length});
   if(args.op==='remove-section'){org.sections=org.sections.filter(s=>s.id!==args.sectionId);for(const c of next.conversations)if(c.sectionId===args.sectionId)c.sectionId=null;}
   if(args.op==='rename-section'){const section=org.sections.find(s=>s.id===args.sectionId);if(section)section.name=String(args.name);}
   if(args.op==='set-sort')org.sort=args.sort as 'recent'|'manual';
   if(args.op==='move'&&args.projectId){const p=org.projectPlacements.find(p=>p.projectId===args.projectId);if(p)p.sectionId=args.sectionId as string|null;}
   org.revision++;next.revision++;setWorkspace(next);return next;
  },
  transition:async()=>workspace,
  reconcileOrganization:async()=>{},
  select:async(id:string)=>{setSelectedId(id);},
  newChat:()=>{setSelectedId('');},
  setExperience:()=>{},
 } as unknown as ConversationController;
 (window as unknown as {__run41:unknown}).__run41={calls,state:()=>({workspace,selectedId})};
 return <div className="zer0-shell run41-layout"><NavigationSidebar compact={false} overlay={false} onToggle={()=>{}} chat={chat} conversations={state}/><main className="run41-main"><h1>{workspace.conversations.find(c=>c.id===selectedId)?.title??'New Chat'}</h1><p>Run41 synthetic data · actual sidebar component · no service or model.</p><output id="run41-events" aria-label="Synthetic pointer event evidence"/></main></div>;
}
createRoot(document.getElementById('app')!).render(<App/>);
