import {CODEX_COPY} from '../chat/codexCopy';
import {useEffect,useRef,useState,type DragEvent} from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem} from '../../components/ui/dropdown-menu';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '../../components/ui/dialog';
import type {Conversation} from '../../lib/zeroos/types';
import {conversationInExperience} from '../../../shared/contracts/conversationExperience';
import type {ConversationController,ConversationState} from '../state/conversationController';
import {ProjectClient,type OrganizationProject} from '../api/projectClient';
import {chatOrganizationArgs,chatUnread} from './chatOrganizationCommands';
import {chatDisplayTitle} from './chatTitle';
import {ChatDeleteActions,chatDeleteDescription,chatDeleteMessage,confirmChatDelete} from './chatDeleteGuidance';
import {restoreRefusalGuidance} from '../../lib/zeroos/restoreGuidance';
import {CODING_SESSION_DELETE_COPY,CodingSessionDeleteBody,CodingSessionDeleteClient,effectiveCodingDeleteChoice,runCodingSessionDelete,usesCodingSessionDelete,type CodingDeleteFiles,type CodingDeletePreview} from './codingSessionDelete';
/** Legacy task-only inbox labels and grouping. */
export {INBOX_COPY} from './inboxCopy';
export {groupInboxTasks,inboxBucket} from './inboxGroups';

type DragIdentity={kind:'chat'|'project';id:string;sourceRevision:number};
const dragType='application/x-zer0-organization';
const active=(c:Conversation)=>!c.state||c.state==='active';
type CodingDeleteView={id:string;title:string;preview:CodingDeletePreview|null;choice:CodingDeleteFiles;busy:boolean;error:string|null;operationId:string};
const newOperationId=()=>typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function'?crypto.randomUUID():'delete-'+Date.now().toString(36)+Math.random().toString(36).slice(2);
export function sidebarChats(rows:Conversation[],sort:'recent'|'manual'){
 // Existing section membership is retained; simplified lists never omit it.
 return [...rows].filter(active).sort((a,b)=>(sort==='manual'?(a.sortOrder??Number.MAX_SAFE_INTEGER)-(b.sortOrder??Number.MAX_SAFE_INTEGER):b.updatedAt-a.updatedAt)||a.id.localeCompare(b.id));
}
export function ConversationOrganizer({chat,state,admissionPending,workingConversations,onNavigate,onOpenProjects,onCreateProject,onOpenProject}:{chat:ConversationController;state:ConversationState;admissionPending?:boolean;workingConversations?:readonly string[];onNavigate?:()=>void;onOpenProjects?:()=>void;onCreateProject?:()=>void;onOpenProject?:(id:string)=>void}){
 const [client]=useState(()=>new ProjectClient()),[projects,setProjects]=useState<OrganizationProject[]>([]),[projectsError,setProjectsError]=useState<string|null>(null);
 client.setExperience(state.experienceForNew);
 const [open,setOpen]=useState({Pinned:true,Projects:true,Recents:true}),[expanded,setExpanded]=useState<Set<string>>(()=>new Set());
 const [menuId,setMenuId]=useState<string|null>(null),[headingMenu,setHeadingMenu]=useState<string|null>(null),[mode,setMode]=useState<'rename'|'delete'|null>(null),[target,setTarget]=useState<string|null>(null),[entry,setEntry]=useState(''),[error,setError]=useState<string|null>(null),[deleteGuidance,setDeleteGuidance]=useState(false);
 const [deleteClient]=useState(()=>new CodingSessionDeleteClient()),[coded,setCoded]=useState<CodingDeleteView|null>(null),[deleteNotice,setDeleteNotice]=useState<string|null>(null);
 const [drag,setDrag]=useState<DragIdentity|null>(null),[over,setOver]=useState<string|null>(null),dragRef=useRef<DragIdentity|null>(null),opener=useRef<HTMLElement|null>(null);
 const workspace=state.workspace,revision=workspace?.organization?.revision??0,sort=workspace?.organization?.sort??'recent';
 const placement=(id:string)=>workspace?.organization?.projectPlacements.find(p=>p.projectId===id);
 const orderedProjects=[...projects].sort((a,b)=>Number(!!placement(b.id)?.pinned)-Number(!!placement(a.id)?.pinned)||(placement(a.id)?.order??Number.MAX_SAFE_INTEGER)-(placement(b.id)?.order??Number.MAX_SAFE_INTEGER)||a.name.localeCompare(b.name));
 const rows=sidebarChats((workspace?.conversations??[]).filter(c=>conversationInExperience(c,state.experienceForNew)),sort),blocked=state.stale||!!state.organizationPending||!!state.organizationUncertain;
 const shownProjects=new Set(open.Projects?orderedProjects.filter(project=>expanded.has(project.id)).map(project=>project.id):[]);
 const recent=rows.filter(chat=>!chat.pinned&&!(chat.projectId&&shownProjects.has(chat.projectId)));
 useEffect(()=>{if(workspace?.revision===undefined||state.stale)return;let live=true;client.list().then(value=>{if(live){setProjects(value.projects.filter(p=>p.state==='active'));setProjectsError(null);}}).catch(e=>{if(live)setProjectsError(e instanceof Error?e.message:'Projects unavailable.');});return()=>{live=false;};},[client,workspace,state.stale]);
 const find=(id:string|null)=>rows.find(c=>c.id===id);
 const deleteGuided=mode==='delete'&&(deleteGuidance||!!find(target)?.projectId);
 const send=async(args:Record<string,unknown>,sourceRevision=revision)=>{setError(null);try{await chat.organize(args,sourceRevision);setMode(null);}catch(e){setError(e instanceof Error?e.message:'Organization outcome unavailable.');}};
 // 69202: one-confirmation Delete for a ZER0 Coding session; the server reports eligibility and outcome.
 const openCodingDelete=(c:Conversation,title:string)=>{
  const access=workspace?.access;if(!access)return;
  setCoded({id:c.id,title,preview:null,choice:'keep',busy:false,error:null,operationId:newOperationId()});setDeleteNotice(null);setError(null);setMode('delete');
  deleteClient.preview(access,c.id).then(preview=>setCoded(v=>v&&v.id===c.id?{...v,preview}:v),e=>setCoded(v=>v&&v.id===c.id?{...v,error:e instanceof Error?e.message:'Delete unavailable.'}:v));
 };
 const confirmCodingDelete=async()=>{
  const current=coded,access=workspace?.access;if(!current?.preview||!access||current.busy)return;
  setCoded({...current,busy:true,error:null});
  const run=await runCodingSessionDelete(deleteClient,access,current.preview,current.choice,current.operationId);
  if(run.kind==='deleted'){try{chat.adoptRemovedCodingSession(current.id,run.result.workspace);}catch{void chat.reconcileOrganization();}setDeleteNotice(run.result.outcome.message);setCoded(null);setMode(null);return;}
  if(run.kind==='refused'&&run.message===CODING_SESSION_DELETE_COPY.missing){void chat.reconcileOrganization();setDeleteNotice(run.message);setCoded(null);setMode(null);return;}
  if(run.kind==='refused'){
   // A definite refusal changed nothing (a failed Trash move keeps the session and files). Show the current choice again.
   let preview:CodingDeletePreview|null=current.preview;try{preview=await deleteClient.preview(access,current.id);}catch{/* keep the last observation */}
   setCoded(v=>v&&v.id===current.id?{...v,busy:false,error:run.message,preview,choice:preview?effectiveCodingDeleteChoice(preview,v.choice):'keep',operationId:newOperationId()}:v);return;
  }
  setCoded(v=>v&&v.id===current.id?{...v,busy:false,error:run.message}:v);
 };
 const move=(c:Conversation,projectId:string|null)=>send(chatOrganizationArgs(c,'project',projectId,workspace?.revision??0));
 const clear=()=>{dragRef.current=null;setDrag(null);setOver(null);};
 const start=(e:DragEvent,source:DragIdentity)=>{if(blocked){e.preventDefault();return;}dragRef.current=source;setDrag(source);e.dataTransfer.effectAllowed='move';e.dataTransfer.setData(dragType,JSON.stringify(source));};
 const hover=(e:DragEvent,key:string)=>{if(!dragRef.current||blocked||dragRef.current.sourceRevision!==revision)return;e.preventDefault();e.dataTransfer.dropEffect='move';setOver(key);};
 const drop=async(e:DragEvent,command:(source:DragIdentity)=>Record<string,unknown>|null)=>{e.preventDefault();const source=dragRef.current;let valid=false;try{const input=JSON.parse(e.dataTransfer.getData(dragType));valid=!!source&&!blocked&&source.sourceRevision===revision&&input.id===source.id&&input.kind===source.kind&&input.sourceRevision===source.sourceRevision;}catch{valid=false;}const args=valid&&source?command(source):null;clear();if(!valid){setError('Drop cancelled or organization changed. Nothing moved.');return;}if(args&&source)await send(args,source.sourceRevision);};
 const heading=(name:keyof typeof open)=> <div className={`zer0-sidebar-heading ${over===name?'is-drop-target':''}`} onContextMenu={e=>{e.preventDefault();setHeadingMenu(name);}} onDragOver={e=>hover(e,name)} onDrop={e=>void drop(e,source=>{const c=source.kind==='chat'?find(source.id):null;return name==='Pinned'&&c&&!c.pinned?chatOrganizationArgs(c,'pin'):name==='Recents'&&c?.projectId?chatOrganizationArgs(c,'project',null,workspace?.revision??0):null;})}>
  <button type="button" className="zer0-sidebar-heading-toggle" aria-label={name} aria-expanded={open[name]} onClick={()=>setOpen(v=>({...v,[name]:!v[name]}))}>{name}<span aria-hidden="true">{open[name]?'⌄':'›'}</span></button>
  <span className="zer0-sidebar-heading-actions">{name!=='Pinned'&&<DropdownMenu open={headingMenu===name} onOpenChange={value=>setHeadingMenu(value?name:null)}><DropdownMenuTrigger asChild><button aria-label={`${name} options`}>⋯</button></DropdownMenuTrigger><DropdownMenuContent className="zer0-project-menu" align="end">{name==='Recents'&&<><DropdownMenuItem disabled={blocked} onSelect={()=>void send({op:'set-sort',sort:'recent'})}>Sort by recent activity{sort==='recent'?' ✓':''}</DropdownMenuItem><DropdownMenuItem disabled={blocked} onSelect={()=>void send({op:'set-sort',sort:'manual'})}>Manual order{sort==='manual'?' ✓':''}</DropdownMenuItem></>}{name==='Projects'&&<DropdownMenuItem onSelect={onOpenProjects}>Manage Projects</DropdownMenuItem>}</DropdownMenuContent></DropdownMenu>}{name==='Projects'&&<button type="button" aria-label="Create Project" title="Create Project" onClick={onCreateProject}>+</button>}</span>
 </div>;
 const renderChat=(c:Conversation,group:string)=>{
 const title=chatDisplayTitle(c);
 return <div key={group+':'+c.id} data-chat-id={c.id} className={`zer0-chat-organize-row ${over==='chat:'+c.id?'is-drop-target':''}`} tabIndex={0} draggable={!blocked}
  onDragStart={e=>{e.stopPropagation();start(e,{kind:'chat',id:c.id,sourceRevision:revision});}} onDragEnd={clear}
  onDragOver={e=>hover(e,'chat:'+c.id)} onDrop={e=>{e.stopPropagation();void drop(e,source=>{const a=source.kind==='chat'?find(source.id):null;return a&&a.id!==c.id&&a.projectId===c.projectId&&a.sectionId===c.sectionId&&!!a.pinned===!!c.pinned?chatOrganizationArgs(a,'reorder',c.id,workspace?.revision??0):null;});}}
  onContextMenu={e=>{e.preventDefault();if(!blocked)setMenuId(group+':'+c.id);}} onKeyDown={e=>{if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();if(!blocked)setMenuId(group+':'+c.id);}}}>
  <button type="button" className="zer0-chat-row-title" title={title} disabled={!chat.canNavigate()||admissionPending} aria-current={c.id===state.selectedId?'page':undefined} onClick={()=>{onNavigate?.();void chat.select(c.id);}}><span>{title}</span>{c.experience==='zer0'&&!state.stale&&workingConversations?.includes(c.id)&&<span className="zer0-coding-spinner zer0-chat-running" role="img" aria-label={CODEX_COPY.live.runningChat}/>}
   {chatUnread(c)&&<span className="zer0-unread-dot" aria-label="Unread">●</span>}</button>
  <DropdownMenu open={menuId===group+':'+c.id} onOpenChange={value=>setMenuId(value?group+':'+c.id:null)}><DropdownMenuTrigger asChild><button type="button" className="zer0-chat-row-actions" aria-label={`Chat actions for ${title}`} disabled={blocked}>⋯</button></DropdownMenuTrigger><DropdownMenuContent className="zer0-project-menu" align="end">
   <DropdownMenuItem onSelect={e=>{opener.current=typeof HTMLElement!=='undefined'&&e.currentTarget instanceof HTMLElement?e.currentTarget:null;setTarget(c.id);setEntry(title);setMode('rename');}}>Rename</DropdownMenuItem>
   <DropdownMenuItem onSelect={()=>void send(chatOrganizationArgs(c,'pin'))}>{c.pinned?'Unpin':'Pin'}</DropdownMenuItem>
   <Menu.Sub><Menu.SubTrigger className="zero-action-row zer0-menu-subtrigger">Project <span>›</span></Menu.SubTrigger><Menu.Portal><Menu.SubContent className="zer0-project-menu" sideOffset={4}><DropdownMenuItem onSelect={()=>void move(c,null)}>Standalone{!c.projectId?' ✓':''}</DropdownMenuItem>{projects.map(p=><DropdownMenuItem key={p.id} onSelect={()=>void move(c,p.id)}>{p.name}{c.projectId===p.id?' ✓':''}</DropdownMenuItem>)}</Menu.SubContent></Menu.Portal></Menu.Sub>
   <DropdownMenuItem disabled={c.id===state.selectedId&&!!state.unsavedReply} title={c.id===state.selectedId&&state.unsavedReply?'Save a copy if needed, then dismiss the unsaved reply before deleting this chat.':undefined} onSelect={e=>{opener.current=typeof HTMLElement!=='undefined'&&e.currentTarget instanceof HTMLElement?e.currentTarget:null;setTarget(c.id);if(usesCodingSessionDelete(c,state.experienceForNew)){openCodingDelete(c,title);return;}setCoded(null);setError(null);setDeleteGuidance(false);setMode('delete');}}>Delete</DropdownMenuItem>
  </DropdownMenuContent></DropdownMenu>
 </div>;
 };
 return <section className="zer0-recents zer0-organizer" aria-label="Chat organization" data-dragging={drag?drag.kind+':'+drag.id:undefined} onKeyDown={e=>{if(e.key==='Escape'&&dragRef.current)clear();}}>
  {heading('Pinned')}{open.Pinned&&<div className="zer0-sidebar-group">{rows.filter(c=>c.pinned).map(c=>renderChat(c,'pinned'))}</div>}
  {heading('Projects')}{open.Projects&&<div className="zer0-sidebar-group">{orderedProjects.map(p=><div key={p.id} data-project-id={p.id} draggable={!blocked} onDragStart={e=>{e.stopPropagation();start(e,{kind:'project',id:p.id,sourceRevision:revision});}} onDragEnd={clear} className={`zer0-sidebar-project ${over==='project:'+p.id?'is-drop-target':''}`} onDragOver={e=>hover(e,'project:'+p.id)} onDrop={e=>void drop(e,source=>{if(source.kind==='chat'){const c=find(source.id);return c&&c.projectId!==p.id?chatOrganizationArgs(c,'project',p.id,workspace?.revision??0):null;}const from=placement(source.id),to=placement(p.id);return from&&source.id!==p.id&&from.sectionId===to?.sectionId&&from.pinned===to?.pinned?{op:'move',projectId:source.id,sectionId:from.sectionId??null,beforeId:p.id}:null;})}>
   <div className="zer0-sidebar-project-title"><button type="button" aria-label={`Expand Project ${p.name}`} aria-expanded={expanded.has(p.id)} onClick={()=>setExpanded(value=>{const next=new Set(value);if(next.has(p.id))next.delete(p.id);else next.add(p.id);return next;})}>{expanded.has(p.id)?'⌄':'›'}</button><button className="zer0-project-drop-title" onClick={()=>onOpenProject?.(p.id)}>{p.name}</button></div>
   {expanded.has(p.id)&&<div className="zer0-sidebar-project-chats">{rows.filter(c=>c.projectId===p.id&&!c.pinned).map(c=>renderChat(c,'project:'+p.id))}{!rows.some(c=>c.projectId===p.id)&&<small>No chats yet</small>}</div>}
  </div>)}</div>}
  {projectsError&&<p role="alert">{projectsError}</p>}
  {heading('Recents')}{open.Recents&&<div className="zer0-sidebar-group">{recent.map(c=>renderChat(c,'recent'))}</div>}
  {workspace?.conversations.some(c=>c.state==='deleted'&&conversationInExperience(c,state.experienceForNew))&&<details className="zer0-deleted-chat-list"><summary>Recently Deleted</summary>{workspace.conversations.filter(c=>c.state==='deleted'&&conversationInExperience(c,state.experienceForNew)).map(c=><div key={c.id}>{chatDisplayTitle(c)}<button disabled={blocked} onClick={()=>void chat.transition(c.id,'active',c.projectId??null).catch(e=>setError(e instanceof Error?e.message:'Restore unavailable.'))}>Restore</button></div>)}</details>}
  {state.stale&&<p>Conversation history unavailable. Refresh reads.</p>}{!rows.length&&!state.stale&&<small>No saved conversations</small>}
  {deleteNotice&&<p role="status">{deleteNotice}</p>}
  {(error||state.organizationError)&&<p role="alert">{restoreRefusalGuidance(chatDeleteMessage(error??state.organizationError),'zer0')}</p>}{state.organizationUncertain&&<button onClick={()=>void chat.reconcileOrganization()}>Read current organization — no retry</button>}{state.organizationPending&&<p role="status">Saving organization…</p>}
  <Dialog open={mode!==null} onOpenChange={value=>{if(!value&&!state.organizationPending&&!coded?.busy){setMode(null);setCoded(null);}}}><DialogContent className="zer0-project-dialog" overlayClassName="zer0-project-overlay" onCloseAutoFocus={e=>{const element=opener.current;if(element?.isConnected){e.preventDefault();element.focus();}}}><DialogTitle>{mode==='rename'?'Rename chat':coded?CODING_SESSION_DELETE_COPY.title(coded.title):'Delete chat'}</DialogTitle><DialogDescription>{mode==='delete'?(coded?CODING_SESSION_DELETE_COPY.body:chatDeleteDescription(deleteGuided)):'Rename only; code, grants, approvals and running work stay unchanged.'}</DialogDescription>
   {mode==='rename'&&<form onSubmit={e=>{e.preventDefault();const c=find(target);if(c&&entry.trim())void send(chatOrganizationArgs(c,'rename',entry.trim()));}}><label>Chat name<input value={entry} maxLength={240} onChange={e=>setEntry(e.target.value)}/></label><button disabled={blocked||!entry.trim()}>Save name</button></form>}
   {mode==='delete'&&coded?<CodingSessionDeleteBody preview={coded.preview} choice={coded.choice} onChoice={choice=>setCoded(v=>v?{...v,choice}:v)} busy={coded.busy} error={coded.error} unsavedReply={coded.id===state.selectedId&&!!state.unsavedReply}
    onConfirm={()=>void confirmCodingDelete()} onCancel={()=>{setMode(null);setCoded(null);}}/>
   :mode==='delete'?<ChatDeleteActions guidance={deleteGuided} blocked={blocked} unsavedReply={target===state.selectedId&&!!state.unsavedReply} error={error} onClose={()=>setMode(null)}
    onConfirm={()=>{const c=find(target);if(c)void confirmChatDelete(c,(id,next,projectId)=>chat.transition(id,next,projectId)).then(outcome=>{if(outcome.kind==='deleted')setMode(null);else if(outcome.kind==='guidance'){setError(null);setDeleteGuidance(true);}else setError(outcome.message);});}}/>
   :<>{error&&<p role="alert">{error}</p>}<button onClick={()=>setMode(null)}>Cancel</button></>}
  </DialogContent></Dialog>
 </section>;
}
