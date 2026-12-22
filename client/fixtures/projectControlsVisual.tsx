/** Offline renderer qualification fixture. All operations stay in memory; no product API or native actions. */
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {ProjectControls} from '../../src/zer0/navigation/ProjectControls';import {ProjectClient,type OrganizationProject} from '../../src/zer0/api/projectClient';
import '../../src/zer0/styles.css';
import {initializeZER0Theme} from '../../src/zer0/theme';
initializeZER0Theme();
const project:OrganizationProject={id:'p',name:'zeroOS',note:'Local tools and experiments',state:'active',sourceLinks:[{id:'s',codingProjectId:'code',label:'zeroOS'}],primarySourceId:'s'};
let revision=1;const organization={version:1 as const,revision:0,sort:'recent' as const,sections:[{id:'work',name:'Work',order:0}],projectPlacements:[] as {projectId:string;pinned:boolean;sectionId:string|null;order:number}[]};
const members=[{access:'user',id:'eligible',title:'Design notes',state:'active',revision:1,projectId:'p'},{access:'user',id:'live',title:'Active Coding draft',state:'active',revision:1,projectId:'p'}];
const requests:unknown[]=[];(window as unknown as {requests:unknown[]}).requests=requests;window.fetch=async()=>{throw Error('Network forbidden in renderer fixture');};
const client=new ProjectClient(async(url,init)=>{const path=new URL(String(url)).pathname,body=init?.body?JSON.parse(String(init.body)):null;requests.push({path,method:init?.method,body});let data:unknown;
 if(path==='/projects/members')data={members};else if(path==='/projects')data={revision,projects:[project]};else if(path==='/conversations')data={workspace:{revision,organization,conversations:[],currentId:''}};
 else if(path==='/projects/p'&&init?.method==='PATCH'){project.name=body.name;project.note=body.note;revision++;data=project;}
 else if(path==='/conversations/archive'||path==='/conversations/restore'){if(body.conversationId==='live')return new Response(JSON.stringify({ok:false,error:{message:'Linked Coding work is active.'}}),{status:409});members[0].state=path.endsWith('archive')?'archived':'active';revision++;data={workspace:{revision}};}
 else if(path==='/conversations/organize'){organization.revision++;if(body.op==='pin')organization.projectPlacements=[{projectId:'p',pinned:body.pinned,sectionId:null,order:0}];data={workspace:{organization}};}
 else throw Error('Fixture refuses unsupported operation '+path);
 return new Response(JSON.stringify({ok:true,data}));});
function App(){const [,render]=useState(0);return <main className="zer0-navigation-view" style={{padding:32,width:430}}><h1>Projects</h1><ProjectControls project={project} revision={revision} organization={organization} client={client} disabled={false} refresh={async()=>render(n=>n+1)} select={()=>{}}><button>{project.name}</button></ProjectControls><p>Offline rendering fixture · no product connection</p></main>;}
document.documentElement.dataset.theme=new URLSearchParams(location.search).get('theme')??'dark';createRoot(document.getElementById('root')!).render(<App/>);
