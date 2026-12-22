import {useCallback,useEffect,useRef,useState} from 'react';
import {publishDockActivity} from './identity/dockActivity';
import {ZER0Shell} from './ZER0Shell';
import {combineQuitProjections,initialConversationOpen,openConversationWindow,type ConversationOpen,type QuitProjection} from './viewIdentity';
/** At most two retained pane instances per trusted native document. Closing only detaches reads. */
export function ConversationViews(){
 const [panes,setPanes]=useState<{id:string;open:ConversationOpen|null;visible:boolean;openRevision:number}[]>(()=>[{id:'view-1',open:initialConversationOpen(),visible:true,openRevision:0}]);
 const [focused,setFocused]=useState('view-1'),[hostVisible,setHostVisible]=useState(true),[error,setError]=useState<string|null>(null);
 const dockStates=useRef(new Map<string,boolean>());
 const publishDock=useCallback((id:string,value:boolean)=>{dockStates.current.set(id,value);publishDockActivity([...dockStates.current.values()].some(Boolean));},[]);
 const projections=useRef(new Map<string,QuitProjection>());
 const publish=useCallback((id:string,value:QuitProjection)=>{projections.current.set(id,value);const native=window as Window&{webkit?:{messageHandlers?:{zer0QuitStatus?:{postMessage:(v:unknown)=>void}}}};native.webkit?.messageHandlers?.zer0QuitStatus?.postMessage(combineQuitProjections([...projections.current.values()]));},[]);
 useEffect(()=>{const visibility=(event:Event)=>{if(!(event instanceof CustomEvent)||!event.detail||Object.keys(event.detail).length!==1||typeof event.detail.visible!=='boolean')return;setHostVisible(event.detail.visible);};window.addEventListener('zer0:view-visibility',visibility);return()=>window.removeEventListener('zer0:view-visibility',visibility);},[]);
 const split=useCallback((open:ConversationOpen)=>{setPanes(current=>current.length===1?[...current,{id:'view-2',open,visible:true,openRevision:1}]:current.map(p=>p.id==='view-2'?{...p,open,openRevision:p.openRevision+1,visible:true}:p));setFocused('view-2');setError(null);},[]);
 const newWindow=useCallback((open:ConversationOpen)=>{void openConversationWindow(open).then(()=>setError(null)).catch(e=>setError(e instanceof Error?e.message:'Window opening unconfirmed.'));},[]);
 return <div className="zer0-view-window" aria-label="Conversation views" data-split={panes.filter(p=>p.visible).length===2}>{error&&<p className="zer0-view-error" role="alert">{error}</p>}{panes.map(p=><section key={p.id} className="zer0-view-pane" hidden={!p.visible} aria-label={`Conversation pane ${p.id==='view-1'?1:2}`} data-focused={focused===p.id} onFocusCapture={()=>setFocused(p.id)} onPointerDownCapture={()=>setFocused(p.id)}>{p.id==='view-2'&&<button className="zer0-close-pane" aria-label="Close pane 2" onClick={()=>{setPanes(current=>current.map(v=>v.id===p.id?{...v,visible:false}:v));setFocused('view-1');}}>Close pane</button>}<ZER0Shell viewId={p.id} initialOpen={p.open} openRevision={p.openRevision} focused={focused===p.id&&p.visible&&hostVisible} visible={p.visible&&hostVisible} onOpenSplit={split} onOpenWindow={newWindow} onDockActivity={value=>publishDock(p.id,value)} onQuitStatus={value=>publish(p.id,value)}/></section>)}</div>;
}
