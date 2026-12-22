import {Dialog,DialogContent,DialogTitle,DialogDescription} from '../../components/ui/dialog';
import {ProjectControls} from './ProjectControls';
import {experienceLabel,conversationInExperience} from '../../../shared/contracts/conversationExperience';
import {useEffect,useState} from 'react';
import type {BuildController,BuildState} from '../state/buildController';
import type {ConversationController,ConversationState} from '../state/conversationController';
import {ProjectClient,type ProjectList} from '../api/projectClient';

/** Projects can link an approved folder. Only the Coding working-folder flow can grant access. */
export function ConversationProjects({chat,state,build,buildState,online,initialProjectId,createRequested=0,onCreateHandled}:{initialProjectId?:string|null;createRequested?:number;onCreateHandled?:()=>void;chat:ConversationController;state:ConversationState;build:BuildController;buildState:BuildState;online:boolean}){
 const [data,setData]=useState<ProjectList|null>(null),[selected,setSelected]=useState<string|null>(null),[name,setName]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null),[uncertain,setUncertain]=useState(false);
 const [client]=useState(()=>new ProjectClient());client.setExperience(state.experienceForNew);
 const [folders,setFolders]=useState<Awaited<ReturnType<ProjectClient['status']>>['projects']>([]);
 const [createOpen,setCreateOpen]=useState(false);
 const [scopes,setScopes]=useState<Awaited<ReturnType<ProjectClient['scopedAccess']>>|null>(null);
 useEffect(()=>{if(createRequested){setCreateOpen(true);onCreateHandled?.();}},[createRequested,onCreateHandled]);
 useEffect(()=>{if(initialProjectId)setSelected(initialProjectId);},[initialProjectId]);
 const project=data?.projects.find(p=>p.id===selected&&p.state==='active');
 const chatBlocked=busy||!online||state.phase!=='idle'||!!state.active||!!state.unsavedReply;
 const buildBusy=buildState.busy||!!buildState.task?.active;
 const blocked=chatBlocked||buildBusy;
 const read=async()=>{const [p,c,a]=await Promise.all([client.list(),state.experienceForNew==='zer0'?client.status():Promise.resolve({projects:[]}),state.experienceForNew==='zer0'?client.scopedAccess():Promise.resolve(null)]);setData(p);setFolders(c.projects);setScopes(a);await chat.refresh();};
 useEffect(()=>{let alive=true;if(online)void Promise.all([client.list(),state.experienceForNew==='zer0'?client.status():Promise.resolve({projects:[]}),state.experienceForNew==='zer0'?client.scopedAccess():Promise.resolve(null)]).then(([p,c,a])=>{if(alive){setData(p);setFolders(c.projects);setScopes(a);}}).catch(e=>{if(alive)setError(String(e.message));});return()=>{alive=false;};},[client,online,state.experienceForNew]);
 const run=async(work:()=>Promise<void>,mutation=false)=>{if(blocked)return;setBusy(true);setError(null);try{await work();}catch(e){setError(e instanceof Error?e.message:'Project operation unavailable.');if(mutation){setUncertain(true);setNotice('The change could not be confirmed. Refresh Projects and access to check it. Your request will not be repeated.');}}finally{setBusy(false);}};
 const revokeScope=async(locationId:string)=>{if(busy||!online||uncertain||!scopes)return;setBusy(true);setError(null);try{await client.scopedControl({version:1,op:'revoke',locationId,expectedPeRevision:scopes.peRevision});await read();setNotice('Access revoked. Your files are unchanged.');}catch(e){setError(e instanceof Error?e.message:'Revocation unconfirmed.');setUncertain(true);setNotice('Refresh Coding access to check whether access was revoked. Your request will not be repeated.');}finally{setBusy(false);}};
 const refresh=()=>run(async()=>{await read();setUncertain(false);setNotice('Projects and access refreshed.');});
 const source=async(op:'attach'|'detach'|'set-primary',id:string|null)=>{if(!project||!data||uncertain)return;await client.sources({version:1,operationId:crypto.randomUUID(),projectId:project.id,expectedRevision:data.revision,op,...(op==='attach'?{codingProjectId:id}:{sourceId:id})});await read();};
 const chats=state.workspace?.conversations.filter(c=>c.projectId===project?.id&&(!c.state||c.state==='active')&&conversationInExperience(c,state.experienceForNew))??[];
 return <section className="zer0-navigation-view zer0-organizational-projects" aria-label="Projects">
  <p className="zer0-view-description">Projects organize chats. Creating a Project gives it no access to your files.</p>
  {!online&&<p role="status">Projects unavailable while disconnected.</p>}
  {error&&<p role="alert" className="zer0-read-error">{error}</p>}{notice&&<p role="status">{notice}</p>}
  <button className="zer0-page-action" disabled={blocked} onClick={refresh}>Refresh Projects and access</button>
  <button type="button" className="zer0-page-action is-primary" disabled={blocked} onClick={()=>setCreateOpen(true)}>Create Project</button>
  <Dialog open={createOpen} onOpenChange={value=>{if(!busy)setCreateOpen(value);}}><DialogContent className="zer0-project-dialog" overlayClassName="zer0-project-overlay"><DialogTitle>Create Project</DialogTitle><DialogDescription>An optional group for chats. This grants no folder access.</DialogDescription><form className="zer0-context-card" onSubmit={e=>{e.preventDefault();if(!data||uncertain)return;void run(async()=>{const p=await client.create('p_'+crypto.randomUUID().replaceAll('-',''),name.trim(),data.revision);await read();setSelected(p.id);setName('');setCreateOpen(false);},true);}}>
   <label>Project name<input value={name} disabled={blocked} onChange={e=>setName(e.target.value)} maxLength={240}/></label>{state.experienceForNew==='zer0'&&<p>Source folders are optional. You can attach an approved folder later.</p>}<button disabled={blocked||uncertain||!data||!name.trim()}>Create project</button><button type="button" disabled={blocked} onClick={()=>{setName('');setCreateOpen(false);}}>Cancel</button>
  </form></DialogContent></Dialog>
  {data&&!data.projects.some(p=>p.state==='active')&&<p>No Projects yet. Standalone chats remain available.</p>}
  <div className="zer0-record-list">{data?.projects.filter(p=>p.state==='active').sort((a,b)=>Number(state.workspace?.organization?.projectPlacements.find(p=>p.projectId===b.id)?.pinned??false)-Number(state.workspace?.organization?.projectPlacements.find(p=>p.projectId===a.id)?.pinned??false)).map(p=><ProjectControls key={p.id} project={p} revision={data.revision} organization={state.workspace?.organization} client={client} disabled={!online||busy||state.stale} refresh={read} select={()=>{setSelected(p.id);}}><button aria-pressed={p.id===selected} onClick={()=>{setSelected(p.id);}}>{state.workspace?.organization?.projectPlacements.find(x=>x.projectId===p.id)?.pinned?'★ ':''}{p.name}<small>{state.workspace?.conversations.filter(c=>c.projectId===p.id&&(!c.state||c.state==='active')).length??0} chats · {p.sourceLinks?.length??0} sources</small></button></ProjectControls>)}</div>
  <details><summary>Archived Projects</summary>{data?.projects.filter(p=>p.state==='archived').map(p=><div key={p.id}>{p.name}<button disabled={blocked||uncertain} onClick={()=>void run(async()=>{await client.restore(p.id);await read();},true)}>Restore Project</button></div>)}</details>
  {project&&<section className="zer0-context-card" aria-label="Project conversations"><h2>{project.name}</h2>{project.note&&<p>{project.note}</p>}
   <div><button disabled={chatBlocked||state.stale||(state.experienceForNew==='zer0'&&buildBusy)} onClick={()=>void chat.newProjectChat(project.id,state.experienceForNew)}>New {experienceLabel(state.experienceForNew)} chat</button></div>
   {state.stale?<p>History unavailable. Refresh reads.</p>:chats.length?chats.map(c=><button key={c.id} disabled={busy||!online||!chat.canNavigate()} onClick={()=>void chat.select(c.id)}>{c.title} · {c.experience??'Legacy'}</button>):<p>No chats in this Project yet.</p>}
   {state.experienceForNew==='zer0'&&<><h3>Source folders</h3><p>Primary is a future default. Existing chat working folders never change. Detach leaves files and grants intact.</p>
   {!project.sourceLinks?.length&&<p>No source folders attached.</p>}
   {project.sourceLinks?.map(s=>{const f=folders.find(f=>f.id===s.codingProjectId);return <div className="zer0-project-source-row" key={s.id}><strong>{s.label}</strong><p>{f?.realPath??'Folder unavailable'} · {f?.allowedRoots.join(', ')} · {f?.approvalScope?'Current grant':'Grant unavailable'}</p><button disabled={blocked||uncertain} onClick={()=>void run(()=>source('set-primary',s.id),true)}>{project.primarySourceId===s.id?'Primary source':'Set primary'}</button><button disabled={blocked||uncertain} onClick={()=>void run(()=>source('detach',s.id),true)}>Detach</button></div>;})}
   {project.primarySourceId&&<button disabled={blocked||uncertain} onClick={()=>void run(()=>source('set-primary',null),true)}>Clear primary</button>}
  </>}
  </section>}
  {state.experienceForNew==='zer0'&&<details className="zer0-context-card">
   <summary>Folders &amp; access</summary>
   <p>To open an existing Git project, choose its folder at the top of a Coding chat. For new files, choose a location when prompted or set a default in Settings → ZER0.</p>
   <p>Source folders must already be approved. Attaching one leaves its permissions unchanged.</p>
   {scopes?.locations.map(l=><div key={l.id}>
    <p>{l.directory.path} · {l.revokedAt===null?'Approved scope':'Revoked'}</p>
    {l.revokedAt===null&&<button disabled={busy||!online||uncertain} onClick={()=>void revokeScope(l.id)}>Revoke scope</button>}
   </div>)}
   <button disabled={blocked} onClick={refresh}>Refresh Coding access</button>
   {folders.map(f=><div key={f.id}>
    <p>{f.name} · {f.realPath} · {f.allowedRoots.length?f.allowedRoots.join(', '):'Repository tree (protected paths excluded)'} · {f.approvalScope?'Approved':'Grant unavailable'}</p>
    {project&&f.approvalScope&&!project.sourceLinks?.some(s=>s.codingProjectId===f.id)&&
     <button className="zer0-page-action" disabled={blocked||uncertain||(project.sourceLinks?.length??0)>=8} onClick={()=>void run(()=>source('attach',f.id),true)}>Attach approved folder to {project.name}</button>}
   </div>)}
  </details>}
 </section>;
}
