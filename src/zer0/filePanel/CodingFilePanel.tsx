import {Code2,ExternalLink,Globe,Columns2,PanelRightClose,PanelRightOpen,Plus,X} from 'lucide-react';
import {useCallback,useEffect,useId,useMemo,useRef,useState,type CSSProperties} from 'react';
import {CODEX_COPY} from '../chat/codexCopy';
import type {BuildController,BuildState} from '../state/buildController';
import {
 closePanelTab,emptyFilePanel,fileTab,fileTabAwaitingSave,fileTabReadTarget,fileTarget,maximumTabs,openPanelTab,
 panelShortcut,type FileTarget,type PanelState,type PanelTab,
} from './filePanelState';
import {FileChangeView} from '../review/FileDiffCard';
import {computeLineDiff} from '../review/lineDiff';
import {SourceText} from './SourceText';

export type FilePanelActions = {
 open:(state:BuildState,path:string)=>boolean;
 canOpen:(state:BuildState,path:string)=>boolean;
};

type Pane = 'main'|'split';
type FileWorkspace = {main:PanelState;split:PanelState|null;active:Pane;visible:boolean};
const emptyWorkspace:FileWorkspace={main:emptyFilePanel,split:null,active:'main',visible:false};

export function useCodingFilePanel(conversationId:string|null,onShow:()=>void,onSplit?:()=>void){
 const [conversations,setConversations]=useState(()=>new Map<string,FileWorkspace>());
 const workspace=conversationId?conversations.get(conversationId)??emptyWorkspace:emptyWorkspace;
 const panel={...workspace.main,visible:workspace.visible};
 const canAdd=panel.tabs.length+(workspace.split?.tabs.length??0)<maximumTabs;
 const update=useCallback((change:(value:FileWorkspace)=>FileWorkspace)=>{
  if(!conversationId)return;
  setConversations(panels=>{
   const previous=panels.get(conversationId)??emptyWorkspace,next=change(previous);
   return previous===next?panels:new Map(panels).set(conversationId,next);
  });
 },[conversationId]);
 function updatePane(pane:Pane,change:(panel:PanelState)=>PanelState){
  update(current=>{
   const group=current[pane];
   if(!group)return current;
   const next=change(group);
   return {...current,[pane]:next,active:pane,visible:current.visible||next.tabs.length>0};
  });
 }
 function tabFor(pane:Pane,state:BuildState,path:string){
  const target=fileTarget(state,path),group=workspace[pane];
  if(!target||target.conversationId!==conversationId||!group)return;
  const tab=fileTab(target);
  if(canAdd||group.tabs.some(item=>item.id===tab.id||item.id===group.selected&&item.kind==='new'))return tab;
 }
 function openIn(pane:Pane,state:BuildState,path:string){
  const tab=tabFor(pane,state,path);
  if(!tab)return false;
  updatePane(pane,previous=>openPanelTab(previous,tab,true));
  onShow();
  return true;
 }
 const open:FilePanelActions['open']=(...args)=>openIn(workspace.active,...args);
 const canOpen:FilePanelActions['canOpen']=(...args)=>!!tabFor(workspace.active,...args);
 function show(){onShow();update(previous=>({...previous,visible:true}));}
 function hide(){update(previous=>({...previous,visible:false}));}
 function newTab():PanelTab{return {id:crypto.randomUUID(),kind:'new'};}
 function add(pane:Pane){if(!canAdd)return;const tab=newTab();updatePane(pane,previous=>openPanelTab(previous,tab));}
 function close(pane:Pane,id:string){
  update(current=>{
   const group=current[pane];
   if(!group)return current;
   const next=closePanelTab(group,id);
   if(pane==='split'&&next.tabs.length===0)return {...current,split:null,active:'main',visible:current.main.tabs.length>0};
   if(pane==='main'&&next.tabs.length===0&&current.split)return {...current,main:current.split,split:null,active:'main'};
   return {...current,[pane]:next,visible:next.tabs.length>0};
  });
 }
 function toggleSplit(){
  if(!workspace.split){
   if(!canAdd)return;
   const tab=newTab();
   onSplit?.();
   update(current=>({...current,split:openPanelTab(emptyFilePanel,tab),active:'split'}));
   return;
  }
  update(current=>{
   const tabs=[...current.main.tabs];
   for(const tab of current.split?.tabs??[]){
    if(!tabs.some(existing=>existing.id===tab.id))tabs.push(tab);
   }
   const selected=current.active==='split'?current.split?.selected:current.main.selected;
   return {...current,main:{...current.main,tabs,selected:tabs.find(tab=>tab.id===selected)?.id??tabs[0]?.id??null},split:null,active:'main'};
  });
 }
 return {panel,split:workspace.split,active:workspace.active,open,canOpen,openIn,show,hide,add,canAdd,close,toggleSplit,
  activate:(pane:Pane)=>update(current=>current.active===pane?current:{...current,active:pane}),
  select:(pane:Pane,id:string)=>updatePane(pane,previous=>({...previous,selected:id}))};
}

type PanelController = ReturnType<typeof useCodingFilePanel>;

export function FilePanelToggle({controller,shown,panelId}:{controller:PanelController;shown:boolean;panelId:string}){
 const Icon=shown?PanelRightClose:PanelRightOpen;
 const label=shown?'Hide files':'Show files';
 return <button className="zer0-icon-button" type="button" aria-expanded={shown} aria-controls={panelId}
  aria-label={label} title={label} onClick={shown?controller.hide:controller.show}><Icon size={17} aria-hidden="true"/></button>;
}

export function CodingWebsiteCard({state,panel,build}:{state:BuildState;panel?:FilePanelActions|null;build?:Pick<BuildController,'openPanelSource'>}){
 const result=state.result,website=result?.website;
 const target=website&&fileTarget(state,website.path);
 if(!panel||!result||!website||!target||result.taskId!==target.taskId||result.revision!==target.resultRevision)return null;
 function openCode(element:HTMLElement){
  if(panel?.open(state,website!.path))element.closest('details')?.removeAttribute('open');
 }
 return <>
  <button className="zer0-link-button zer0-standalone-source" type="button" disabled={!panel.canOpen(state,website.path)}
   onClick={event=>openCode(event.currentTarget)}>{CODEX_COPY.card.standalone}</button>
  <section className="zer0-website-card" aria-label={website.title+' - Website'}>
  <Globe size={18} aria-hidden="true"/>
  <strong>{website.title} - Website</strong>
  <details>
   <summary>Open</summary>
   <div className="zer0-website-actions">
    {build&&<OpenSourceCopy key={'browser-'+result.revision} build={build} target={target} revision={result.revision}
     label={CODEX_COPY.card.openInBrowser} destination="browser"/>}
    <button type="button" disabled={!panel.canOpen(state,website.path)} onClick={event=>openCode(event.currentTarget)}>Code</button>
    {build&&<OpenSourceCopy key={result.revision} build={build} target={target} revision={result.revision} label={CODEX_COPY.card.openTextCopy}/>}
   </div>
  </details>
 </section>
 </>;
}

export function CodingFilePanel({controller,id,conversationId,build,buildState,shortcuts}:{
 controller:PanelController;id:string;conversationId:string;build:BuildController;buildState:BuildState;shortcuts:boolean;
}){
 const {panel,split}=controller;
 const pane=useRef<HTMLElement>(null);
 const splitDrag=useRef<{x:number;ratio:number;width:number}|null>(null);
 const [ratio,setRatio]=useState(50);
 const resizeSplit=(value:number)=>setRatio(Math.min(72,Math.max(28,value)));
 const props={controller,conversationId,build,buildState,shortcuts};
 return <aside id={id} ref={pane} className="zer0-file-panel" aria-label="Coding files">
  <div className="zer0-file-groups" data-split={!!split} style={{'--zer0-split-width':ratio+'%'} as CSSProperties}>
   <FilePane {...props} group={panel} name="main"/>
   {split&&<>
    <div className="zer0-file-split-resize" role="separator" tabIndex={0} aria-label={CODEX_COPY.panel.resizeSplit} aria-orientation="vertical"
     aria-valuemin={28} aria-valuemax={72} aria-valuenow={Math.round(ratio)}
     onPointerDown={event=>{
      const width=pane.current?.getBoundingClientRect().width;
      if(event.button!==0||!width)return;
      splitDrag.current={x:event.clientX,ratio,width};
      event.currentTarget.setPointerCapture(event.pointerId);
     }}
     onPointerMove={event=>{const start=splitDrag.current;if(start)resizeSplit(start.ratio+100*(event.clientX-start.x)/start.width);}}
     onLostPointerCapture={()=>{splitDrag.current=null;}}
     onKeyDown={event=>{
      const delta=event.key==='ArrowLeft'?-4:event.key==='ArrowRight'?4:0;
      if(delta){event.preventDefault();resizeSplit(ratio+delta);}
     }}/>
    <FilePane {...props} group={split} name="split"/>
   </>}
  </div>
 </aside>;
}

function FilePane({group,name,controller,conversationId,build,buildState,shortcuts}:{
 group:PanelState;name:Pane;controller:PanelController;conversationId:string;build:BuildController;buildState:BuildState;
 shortcuts:boolean;
}){
 const {add,close,select,hide}=controller;
 const pane=useRef<HTMLDivElement>(null);
 const contentId=useId();
 const selectedIndex=group.tabs.findIndex(tab=>tab.id===group.selected);
 const selected=group.tabs[selectedIndex];
 const selectedTarget=selected?.kind==='code'&&selected.target.conversationId===conversationId?selected.target:undefined;
 const readTarget=selectedTarget&&fileTabReadTarget(buildState,selectedTarget);
 const awaitingSave=!!selectedTarget&&fileTabAwaitingSave(buildState,selectedTarget);
 const focusTab=(index:number)=>pane.current?.querySelectorAll<HTMLElement>('[role=tab]')[index]?.focus();
 useEffect(()=>{
  if(!shortcuts||controller.active!==name)return;
  function key(event:KeyboardEvent){
   const index=panelShortcut(event),tab=index===undefined?undefined:group.tabs[index];
   if(!tab||event.defaultPrevented)return;
   event.preventDefault();
   select(name,tab.id);
   focusTab(index!);
  }
  window.addEventListener('keydown',key);
  return()=>window.removeEventListener('keydown',key);
 },[controller.active,group.tabs,name,select,shortcuts]);
 return <div className="zer0-file-group" ref={pane} data-group={name} onFocusCapture={()=>controller.activate(name)}>
  <header className="zer0-file-tabbar">
   <div className="zer0-file-tabs" role="tablist" aria-label="File tabs">
    {group.tabs.map((tab,index)=>{
     const Icon=tab.kind==='code'?Code2:Plus;
     const label=tab.kind==='new'?'New tab':tab.title;
     return <div className="zer0-file-tab" key={tab.id} role="presentation" data-active={tab.id===selected?.id}>
      <button type="button" role="tab" id={contentId+'-tab-'+index} aria-controls={tab.id===selected?.id?contentId:undefined}
       aria-selected={tab.id===selected?.id} tabIndex={tab.id===selected?.id?0:-1}
       title={index<9?label+' · ⌘'+(index+1):label} aria-keyshortcuts={index<9?'Meta+'+(index+1):undefined}
       onClick={()=>select(name,tab.id)}
       onKeyDown={event=>{
        const next=event.key==='ArrowRight'?(index+1)%group.tabs.length:event.key==='ArrowLeft'?(index+group.tabs.length-1)%group.tabs.length
         :event.key==='Home'?0:event.key==='End'?group.tabs.length-1:-1;
        if(next<0)return;
        event.preventDefault();select(name,group.tabs[next].id);focusTab(next);
       }}>
       <Icon size={14} aria-hidden="true"/><span>{label}</span>
      </button>
      <button type="button" className="zer0-file-tab-close" aria-label={'Close '+label} onClick={()=>close(name,tab.id)}>
       <X size={13} aria-hidden="true"/>
      </button>
     </div>;
    })}
   </div>
   <button type="button" className="zer0-icon-button" title="New tab" aria-label="New tab" disabled={!controller.canAdd} onClick={()=>add(name)}><Plus size={16} aria-hidden="true"/></button>
   {name==='main'&&<>
   <button type="button" className="zer0-icon-button" aria-pressed={!!controller.split} disabled={!controller.canAdd&&!controller.split}
    title={controller.split?'Join panes':'Split pane'} aria-label={controller.split?'Join panes':'Split pane'}
    onClick={controller.toggleSplit}><Columns2 size={16} aria-hidden="true"/></button>
   <button type="button" className="zer0-icon-button" title="Hide files" aria-label="Hide files" onClick={hide}><PanelRightClose size={16} aria-hidden="true"/></button></>}
  </header>
  {selected&&<div className="zer0-file-tab-content" role="tabpanel" id={contentId} aria-labelledby={contentId+'-tab-'+selectedIndex}>
   {selected.kind==='new'?<FilePicker state={buildState} conversationId={conversationId} open={(...args)=>controller.openIn(name,...args)}/>
    :<FileTabContent key={JSON.stringify([selected.id,readTarget])} initialTarget={readTarget} awaitingSave={awaitingSave} build={build}/>}
  </div>}
 </div>;
}

function FilePicker({state,conversationId,open}:{state:BuildState;conversationId:string;open:FilePanelActions['open']}){
 const [query,setQuery]=useState('');
 const observed=[state,...Object.values(state.history??{})];
 const files=observed.flatMap(source=>source.result?.taskId===source.task?.id&&source.task?.draft?.conversationId===conversationId
  ?(source.result?.files??[]).filter(file=>file.path.toLowerCase().includes(query.toLowerCase())&&fileTarget(source,file.path)).map(file=>({source,path:file.path}))
  :[]);
 return <div className="zer0-file-picker">
  <label>Find a result file<input type="search" value={query} onChange={event=>setQuery(event.currentTarget.value)} /></label>
  {files.length?<ul>{files.map(({source,path})=><li key={JSON.stringify([source.task?.id,path])}>
   <button type="button" onClick={()=>open(source,path)}><Code2 size={15} aria-hidden="true"/>{path}</button>
  </li>)}</ul>:<p>{query?'No matching files.':'Open a file from this chat to inspect it.'}</p>}
 </div>;
}

function OpenSourceCopy({build,target,revision,label,destination}:{build:Pick<BuildController,'openPanelSource'>;target:FileTarget;revision?:string;label:string;destination?:'browser'}){
 const [opening,setOpening]=useState(false);
 const [status,setStatus]=useState('');
 const openingRef=useRef(false);
 const copy=CODEX_COPY.card;
 async function open(){
  if(!revision||openingRef.current)return;
  openingRef.current=true;setOpening(true);setStatus('');
  try{
   await build.openPanelSource(target,revision,destination);
   setStatus(destination==='browser'?copy.browserCopyOpened:copy.textCopyOpened);
  }catch{setStatus(destination==='browser'?copy.browserCopyUnconfirmed:copy.textCopyUnconfirmed);}
  finally{openingRef.current=false;setOpening(false);}
 }
 return <div className="zer0-source-copy">
  <button type="button" className="zer0-file-action" title={destination==='browser'?copy.openInBrowser:copy.openTextCopy} disabled={!revision||opening} onClick={()=>void open()}>
   <ExternalLink size={14} aria-hidden="true"/>{label}
  </button>
  {status&&<p className="zer0-file-editor-status" role="status">{status}</p>}
 </div>;
}

function FileTabContent({initialTarget,awaitingSave,build}:{initialTarget:FileTarget|undefined;awaitingSave:boolean;build:BuildController}){
 // The keyed reader remounts when verification identity changes, dropping old bytes and stopping the old read.
 const [target]=useState(initialTarget);
 const [source,setSource]=useState<Awaited<ReturnType<BuildController['readPanelSource']>>|null>(null);
 const [error,setError]=useState('');
 const [diffShown,setDiffShown]=useState(false);
 const diff=useMemo(()=>diffShown&&source?.file.before!==undefined?computeLineDiff(source.file.before,source.file.text):null,[diffShown,source]);
 useEffect(()=>{
  setSource(null);setError('');
  if(!target)return;
  const request=new AbortController();
  void build.readPanelSource(target,request.signal).then(value=>{
   if(!request.signal.aborted)setSource(value);
  },failure=>{
   if(!request.signal.aborted)setError(failure instanceof Error?failure.message:'The file could not be read.');
  });
  return()=>request.abort();
 },[build,target]);
 if(!target)return <p className="zer0-file-panel-message" role="status">{awaitingSave?'Reading verified source…':'This file version is unavailable. Close this tab. If a newer result lists the file, open it there.'}</p>;
 return <>
  <header className="zer0-file-toolbar">
   <code title={target.path}>{target.path}</code>
   {source?.file.before!==undefined&&<button type="button" className="zer0-file-action" aria-pressed={diffShown} onClick={()=>setDiffShown(shown=>!shown)}>Diff</button>}
   <OpenSourceCopy build={build} target={target} revision={source?.revision} label={CODEX_COPY.card.openCode}/>
  </header>
  {source?(diff?<div className="zer0-file-inline-diff"><FileChangeView path={target.path} file={{diff}}/></div>
   :<SourceText path={source.file.path} text={source.file.text}/>)
   :<p className="zer0-file-panel-message" role={error?'alert':'status'}>{error||'Reading verified source…'}</p>}
 </>;
}
