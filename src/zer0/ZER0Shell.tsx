import {ProtectedPresentation} from '../components/ui/protected-presentation';
import {studioAccess,studioContentIdentity,studioContentAllowed,revalidateStudioAccess,pauseStudioContent,observeStudioFetch} from '../lib/zeroos/studioAccess';
import {SESSION_ENDED_STATUS,sessionEndedDirections} from './state/sessionEnded';
import {CodingDraft} from './state/codingDraft';
import {onForgetCodingDraft} from '../lib/zeroos/forgetCodingDraft';
import {ConversationClient} from './api/conversationClient';
import {type ConversationOpen,type QuitProjection} from './viewIdentity';
import {useTranscriptScroll,buildTranscriptContent} from './chat/useTranscriptScroll';
import {useCallback,useEffect,useLayoutEffect,useReducer,useRef,useState,useSyncExternalStore,type CSSProperties} from 'react';
import {RefreshCw,PanelLeft,Settings} from 'lucide-react';
import {NavigationController} from './state/presentation';
import {TaskController} from './state/taskController';
import {BuildController} from './state/buildController';
import {ConversationController,currentConversation} from './state/conversationController';
import {DictationController} from './dictation/controller';
import {OwnerReviewController} from './state/ownerReviewController';
import {NavigationSidebar} from './navigation/NavigationSidebar';
import {chatDisplayTitle} from './navigation/chatTitle';
import {ConversationProjects} from './navigation/ConversationProjects';
import {ProjectReviewDialog} from './navigation/ProjectReviewDialog';
import {BuildReviewDialog} from './build/BuildWorkspace';
/** Approve and Apply are confirmed in place in the Review panel, never in the modal. */
/** Actions the Review panel confirms in place; the shell's generic dialog never opens for them (B16: undo, and Resume/Abandon undo, too; CR MED-2). */
export const REVIEW_PANEL_ACTIONS=['review','apply','undo','undo-resume','undo-abandon'] as const;
import {ConversationWorkspace,ConversationComposer,ConversationContext,SeedControls,CodingStarting,WorkingFolderIndicator} from './chat/ConversationWorkspace';
import {CodingFilePanel,FilePanelToggle,useCodingFilePanel} from './filePanel/CodingFilePanel';
import {RightColumn} from './context/RightColumn';
import {SettingsDrawer} from './context/SettingsDrawer';
import {attachAutoApply,createReviewGates,ReviewGatesContext} from './gates/reviewGates';
import {reviewDraftKey} from './gates/reviewPresence';
import {createPresentation,presentationReducer,visiblePanels} from './presentation';
import {connectionProjection,connectionHeadline,diagnosticClockPending,parseNativeStartup,type NativeStartupStatus} from './state/connectionDiagnostics';
import {enabledMenuCommands,executeMenuCommand,nativeOwnsShortcut,type MenuContext,type SettingsSection} from './nativeHost';
import {themeController} from './theme';
import {dockActivity,publishDockActivity} from './identity/dockActivity';
import {experienceLabel} from '../../shared/contracts/conversationExperience';
import {verifiedConnection} from './state/recentActivityController';
import {composerActivity,useSavedCompletion,usePointerGlow} from './identity/motion';
export function ZER0Shell(props:Omit<Parameters<typeof ZER0ShellContent>[0],'pendingText'>){
 const [pendingText]=useState(()=>new CodingDraft());
 const access=useSyncExternalStore(studioAccess.subscribe,studioAccess.get,studioAccess.get),identity=studioContentIdentity(access);
 return <ZER0ShellContent pendingText={pendingText} key={identity??`closed-${access.generation}`} {...props}/>;
}
function ZER0ShellContent({pendingText,viewId,initialOpen,openRevision=0,focused:ownsFocus=true,visible=true,onQuitStatus,onDockActivity,controller:suppliedController,taskController:suppliedTask,conversationController:suppliedChat,buildController:suppliedBuild}:{pendingText:CodingDraft;viewId?:string;initialOpen?:ConversationOpen|null;openRevision?:number;focused?:boolean;visible?:boolean;onOpenSplit?:(open:ConversationOpen)=>void;onOpenWindow?:(open:ConversationOpen)=>void;onQuitStatus?:(value:QuitProjection)=>void;onDockActivity?:(working:boolean)=>void;controller?:NavigationController;taskController?:TaskController;conversationController?:ConversationController;buildController?:BuildController}){
 const accessState=useSyncExternalStore(studioAccess.subscribe,studioAccess.get,studioAccess.get);
 const shown=useRef(false),[expired,setExpired]=useState(false);if(studioContentAllowed())shown.current=true;
 const checking=accessState.phase==='checking'&&!!studioContentIdentity(accessState)&&shown.current&&!expired;
 useEffect(()=>{if(accessState.phase!=='checking'){setExpired(false);return;}const timer=setTimeout(()=>setExpired(true),10000);return()=>clearTimeout(timer);},[accessState.phase]);
 const [controller]=useState(()=>suppliedController??new NavigationController());
 const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
 const [task]=useState(()=>suppliedTask??new TaskController(controller));
 const taskState=useSyncExternalStore(task.subscribe,task.getSnapshot,task.getSnapshot);
 const [build]=useState(()=>suppliedBuild??new BuildController(controller));
 const buildState=useSyncExternalStore(build.subscribe,build.getSnapshot,build.getSnapshot);
 const openedRevision=useRef(0);
 const [chat]=useState(()=>suppliedChat??new ConversationController(controller,build,new ConversationClient((...args)=>fetch(...args),initialOpen?.access??initialConversationAccess()),undefined,undefined,initialOpen?.conversationId,workspace=>{
  const id=pendingText.preferred(studioAccess.get(),workspace,viewId??'',openRevision);
  if(id)openedRevision.current=openRevision;
  return id;
 }));
 const chatState=useSyncExternalStore(chat.subscribe,chat.getSnapshot,chat.getSnapshot);
 const [editor]=useState(()=>Symbol());
 const interrupted=useSyncExternalStore(pendingText.subscribe,pendingText.pending,pendingText.pending);
 // Subscribe before the passive access handlers freeze and dispose these controllers.
 useLayoutEffect(()=>{
  let previous=studioAccess.get(),forgotten=false;
  const detach=onForgetCodingDraft(()=>{forgotten=true;pendingText.clear();});
  const stop=studioAccess.subscribe(()=>{
   const next=studioAccess.get();
   if(!forgotten&&previous.phase==='allowed'&&next.phase!=='allowed'){
    pendingText.pause(editor,previous,chat.getSnapshot(),viewId??'',openRevision,controller.getSnapshot().draft);
   }
   pendingText.observe(next);
   previous=next;
  });
  return ()=>{stop();detach();};
 },[pendingText,editor,controller,chat,viewId,openRevision]);
 useLayoutEffect(()=>{
  if(!interrupted||accessState!==studioAccess.get()||chatState!==chat.getSnapshot()||state!==controller.getSnapshot())return;
  const text=pendingText.take(editor,accessState,chatState,viewId??'',openRevision,state.connection.status==='online',state.draft);
  if(text!==undefined)controller.setDraft(text);
 },[interrupted,pendingText,editor,controller,chat,accessState,state,chatState,viewId,openRevision]);
 const [dictation]=useState(()=>new DictationController(controller));
 const dictationState=useSyncExternalStore(dictation.subscribe,dictation.getSnapshot,dictation.getSnapshot);
 const [owner]=useState(()=>new OwnerReviewController(controller));
 const ownerState=useSyncExternalStore(owner.subscribe,owner.getSnapshot,owner.getSnapshot);
 const [presentation,dispatch]=useReducer(presentationReducer,typeof window==='undefined'?1440:window.innerWidth,createPresentation);
 const [settingsOpen,setSettingsOpen]=useState(false),[settingsSection,setSettingsSection]=useState<SettingsSection>('general');
 const [diagnosticNow,setDiagnosticNow]=useState(()=>performance.now());
 const [nativeStartup,setNativeStartup]=useState<NativeStartupStatus|null>(null);
 const root=useRef<HTMLDivElement>(null),navigationId=viewId?`${viewId}-navigation`:'zer0-navigation',contextId=viewId?`${viewId}-context`:'zer0-context',stageId=viewId?`${viewId}-stage`:'zer0-stage';
 // Observed work drives the orb, composer light and saved glyph; decoration only, never authority.
 const working=!!chatState.active&&!chatState.stale||!!buildState.task?.active&&!buildState.stale;
 // Dock decoration uses this same fresh visible signal, never quit-warning occupancy.
 const dockWorking=dockActivity({visible,connected:verifiedConnection(state.connection),chatActive:!!chatState.active,chatStale:chatState.stale,codingActive:!!buildState.task?.active,codingStale:buildState.stale});
 useEffect(()=>{
  const publish=()=>{if(onDockActivity)onDockActivity(dockWorking);else publishDockActivity(dockWorking);};
  window.addEventListener('zer0:connection-status-ready',publish);publish();
  return()=>{window.removeEventListener('zer0:connection-status-ready',publish);if(onDockActivity)onDockActivity(false);else publishDockActivity(false);};
 },[dockWorking,onDockActivity]);
 const saved=useSavedCompletion(buildState.task,buildState.stale);
 usePointerGlow(root);
 const composer=useRef<HTMLTextAreaElement>(null),focused=useRef(0),panels=visiblePanels(presentation),overlay=presentation.overlay;
 // zer0a-gates (A6/A7): one Review panel state per shell. Opening reads only; Apply stays two explicit server gates.
 const [gates]=useState(()=>createReviewGates(build));
 useEffect(()=>attachAutoApply(gates,build),[gates,build]);
 gates.repairDraft=(taskId,prompt)=>chat.repairDraft(taskId,prompt);
 gates.canRepairDraft=taskId=>chat.canRepairDraft(taskId);
 const reviewRequest=useSyncExternalStore(gates.presence.subscribe,gates.presence.getSnapshot,gates.presence.getSnapshot);
 const [reviewFocus,setReviewFocus]=useState<string|null>(null);
 const diagnostics=connectionProjection(state,taskState.readiness,diagnosticNow,taskState.readinessLoading),pending=diagnosticClockPending(state.connection);
 const openSettings=useCallback((section:SettingsSection='general')=>{dispatch({type:'close-overlay'});setSettingsSection(section);setSettingsOpen(true);},[]);
 gates.openSettings=openSettings;
 const conversation=currentConversation(chatState);
 const workChat=conversation?.id;
 useEffect(()=>{
  dispatch({type:'close-context'});
  setReviewFocus(null);
 },[workChat]);
 const codingContext=!!conversation?.codingProjectRef&&!!buildState.task;
 gates.panelAvailable=()=>codingContext;
 const reviewKey=codingContext?reviewDraftKey(buildState.task):null;
 // Codex pass: the Review panel no longer opens by itself; View changes / Review changes on the result card opens it.
 void reviewKey;
 // Explicit open from a card or file row; under ~1,100 px this is the overlay sheet.
 useEffect(()=>{if(!reviewRequest)return;gates.presence.consume(reviewRequest.seq);if(!codingContext)return;if(!visiblePanels(presentation).context)dispatch({type:'toggle-context'});dispatch({type:'select-tab',tab:'Changes'});setReviewFocus(reviewRequest.path??null);},[reviewRequest]);// eslint-disable-line react-hooks/exhaustive-deps
 const [projectIntent,setProjectIntent]=useState<{id:string|null;create:number}>({id:null,create:0});
 useEffect(()=>{const unload=(e:BeforeUnloadEvent)=>{if(chat.getSnapshot().unsavedReply){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',unload);return()=>window.removeEventListener('beforeunload',unload);},[chat]);
 useEffect(()=>()=>chat.dispose(),[chat]);
 const chatScreen=!['projects','history','search'].includes(state.screen);
 const workId=conversation?.codingProjectRef?.codingProjectId;
 const [workName,setWorkName]=useState<{chat:string;project:string;name:string}|null>(null);
 useEffect(()=>{
  if(!workId||!workChat||chatState.stale)return;
  let current=true;
  void chat.readWorkingFolder(workChat).then(name=>{
   if(current&&name)setWorkName({chat:workChat,project:workId,name});
  },()=>{});
  return ()=>{current=false;};
 },[chat,workChat,workId,chatState.stale]);
 const workFolder=workName?.chat===workChat&&workName?.project===workId?workName?.name:undefined;
 const fileConversation=chatScreen&&conversation?.experience==='zer0'&&!chatState.stale&&!checking?conversation.id:null;
 const files=useCodingFilePanel(fileConversation,()=>{if(codingContext&&panels.context)dispatch({type:'toggle-context'});},
  ()=>dispatch({type:'resize-right',width:Math.max(presentation.rightWidth,640)}));
 const filePanelId=viewId?viewId+'-file-panel':'zer0-file-panel';
 const showFiles=!!fileConversation&&files.panel.visible&&!(codingContext&&panels.context)&&!overlay;
 const showReview=codingContext&&panels.context;
 const rightColumn=showFiles?'files':showReview&&overlay!=='context'?'review':null;
 const linkedWork=conversation?.messages.some(message=>!!message.workRef);
 const loadingBuild=!!fileConversation&&linkedWork&&!buildState.task&&!buildState.error;
 const transcriptScroll=useTranscriptScroll(chatState.selectedId??'',conversation?.messages??[],chatState.sendSequence,buildTranscriptContent(buildState),chatScreen&&!loadingBuild);
 const title=state.screen==='projects'?'Projects':state.screen==='history'?'History':state.screen==='search'?'Search':(conversation?chatDisplayTitle(conversation):'New Chat');
 const latestReply=conversation?.messages.filter(m=>m.role==='user'||m.role==='assistant').at(-1);
 useEffect(()=>{
  if(!ownsFocus||!visible||!chatScreen||settingsOpen||overlay||latestReply?.role!=='assistant'||typeof IntersectionObserver==='undefined')return;
  const scroll=transcriptScroll.ref.current,marker=Array.from(scroll?.querySelectorAll<HTMLElement>('[data-read-message]')??[]).find(el=>el.dataset.readMessage===latestReply.id);if(!scroll||!marker)return;
  let active=true,exposed=false;const observeRead=()=>{if(active&&exposed&&document.hasFocus()&&!document.hidden&&!document.querySelector('dialog[open], [role="dialog"][data-state="open"]'))void chat.viewedReply(conversation!.id,latestReply.id);};
  const observer=new IntersectionObserver(entries=>{exposed=entries.some(e=>e.target===marker&&e.isIntersecting);observeRead();},{root:scroll,threshold:1});observer.observe(marker);const modals=new MutationObserver(observeRead);modals.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','data-state','aria-hidden','inert']});document.addEventListener('visibilitychange',observeRead);window.addEventListener('focus',observeRead);window.addEventListener('blur',observeRead);
  return()=>{active=false;observer.disconnect();modals.disconnect();document.removeEventListener('visibilitychange',observeRead);window.removeEventListener('focus',observeRead);window.removeEventListener('blur',observeRead);};
 },[chat,ownsFocus,visible,chatScreen,settingsOpen,overlay,conversation?.id,latestReply?.id,chatState.stale,chatState.loading,chatState.phase,chatState.organizationPending,chatState.organizationUncertain,chatState.readVisit,conversation?.readState?.forcedUnread]);

 useEffect(()=>{
  if(!visible)return;
  const restoreFetch=observeStudioFetch(window);
  task.attach();build.attach();chat.attach(!document.hidden);dictation.attach();owner.attach();
  let closed=false, generation=-1, flight=Promise.resolve();
  const update=()=>{
   const next=studioAccess.get();if(generation===next.generation)return;generation=next.generation;
   controller.pauseContent(next.message||'Revalidating content…');
   if(studioContentAllowed()){
    const own=generation;
    flight=flight.then(async()=>{if(closed||own!==studioAccess.get().generation||!studioContentAllowed())return;await controller.connect();if(!closed&&own===studioAccess.get().generation)void dictation.refreshCapabilities();});
   }
  };
  const off=studioAccess.subscribe(update);update();
  let retry=1000;let timer:ReturnType<typeof setTimeout>;
  const check=async()=>{
   await revalidateStudioAccess('content');
   if(!closed&&!document.hidden&&studioContentAllowed())chat.setHistoryVisible(true);
  };
  const poll=async()=>{if(!document.hidden)await check();retry=studioContentAllowed()?2000:Math.min(retry*2,8000);if(!closed)timer=setTimeout(()=>void poll(),retry);};void poll();
  const resume=()=>{
   build.setVisible(!document.hidden);
   if(document.hidden)chat.setHistoryVisible(false);
   pauseStudioContent();
   if(!document.hidden)void check();
  };

  document.addEventListener('visibilitychange',resume);window.addEventListener('pageshow',resume);
  return()=>{closed=true;off();clearTimeout(timer);restoreFetch();controller.pauseContent('Content view closed.');document.removeEventListener('visibilitychange',resume);window.removeEventListener('pageshow',resume);chat.detach();build.dispose();dictation.dispose();owner.dispose();task.dispose();};
 },[controller,task,build,chat,dictation,owner,visible]);
 useEffect(()=>{if(!visible||!initialOpen||openRevision<=openedRevision.current||controller.getSnapshot().connection.status!=='online'||chat.getSnapshot().stale||chat.getSnapshot().loading)return;openedRevision.current=openRevision;void chat.openView(initialOpen.conversationId);},[controller,chat,initialOpen?.conversationId,openRevision,visible,state.connection.status,chatState.stale,chatState.loading]);
 useEffect(()=>{if(!visible)return;let stopped=false;let timer:ReturnType<typeof setTimeout>;const read=async()=>{if(studioContentAllowed())await controller.refreshLifecycle();if(!stopped)timer=setTimeout(()=>void read(),1500);};timer=setTimeout(()=>void read(),1500);return()=>{stopped=true;clearTimeout(timer);};},[controller,visible]);
 useEffect(()=>{if(visible&&state.connection.status==='online')void task.refreshReadiness();},[state.connection.status,state.connection.observation,task,visible]);
 useEffect(()=>{if(!pending)return;const timer=setInterval(()=>setDiagnosticNow(performance.now()),1000);return()=>clearInterval(timer);},[pending]);
 useEffect(()=>{const native=window as Window&{webkit?:{messageHandlers?:{zer0ConnectionStatus?:{postMessage:(v:unknown)=>void};zer0QuitStatus?:{postMessage:(v:unknown)=>void}}}};const publish=()=>{if(ownsFocus)native.webkit?.messageHandlers?.zer0ConnectionStatus?.postMessage(diagnostics);const quit:QuitProjection={version:1,taskActive:!!chatState.active||!!buildState.task?.active||!!buildState.otherTaskActive,taskAwaitingAccess:false,taskStatusUnknown:chatState.stale&&!!chatState.active||buildState.stale&&!!buildState.task,sendUnconfirmed:chatState.hadUnconfirmedRequest||['saving','routing','uncertain'].includes(chatState.phase),actionUnconfirmed:chatState.stopping||buildState.busy||!!buildState.uncertain,unsentDraft:interrupted||!!state.draft.trim()||chatState.attachments.length>0||!!chatState.unsavedReply};if(onQuitStatus)onQuitStatus(quit);else native.webkit?.messageHandlers?.zer0QuitStatus?.postMessage(quit);};const services=(event:Event)=>{if(event instanceof CustomEvent){const value=parseNativeStartup(event.detail);if(value)setNativeStartup(value);}};window.addEventListener('zer0:services',services);window.addEventListener('zer0:connection-status-ready',publish);publish();return()=>{window.removeEventListener('zer0:services',services);window.removeEventListener('zer0:connection-status-ready',publish);};},[diagnostics,chatState,buildState,state.draft,interrupted,ownsFocus,onQuitStatus]);
 useEffect(()=>{if(!visible)return;const refresh=()=>{pauseStudioContent();void revalidateStudioAccess('content').then(()=>{if(studioContentAllowed())void controller.connect().then(()=>chat.refresh());});};window.addEventListener('zer0:revalidate',refresh);window.addEventListener('zer0:content-entry-ready',refresh);return()=>{window.removeEventListener('zer0:revalidate',refresh);window.removeEventListener('zer0:content-entry-ready',refresh);};},[controller,chat,visible]);
 const menuContext=():MenuContext=>({navigation:controller,task,theme:themeController,blocked:!!build.getSnapshot().review||!!controller.getSnapshot().review||!!document.querySelector('dialog[open]:not(.zer0-settings), [role="dialog"][data-state="open"]'),settingsOpen,openSettings,closeOverlay:()=>dispatch({type:'close-overlay'}),toggleSidebar:()=>dispatch({type:'toggle-navigation'}),toggleContext:()=>dispatch({type:'toggle-context'}),conversation:{canNew:chat.canOpenNewChat,newChat:chat.newChat,canStop:()=>!!chat.stopTarget()||build.canStop(),stop:()=>chat.stopTarget()?chat.stop():build.stopCurrent(),canContinue:()=>build.canContinue(),continue:()=>build.prepareAction('continue')}});
 useEffect(()=>{if(!ownsFocus||!visible)return;const native=window as Window&{__ZER0_NATIVE_MENUS__?:boolean;webkit?:{messageHandlers?:{zer0Menu?:{postMessage:(v:unknown)=>void}}}};const handler=native.webkit?.messageHandlers?.zer0Menu;if(!native.__ZER0_NATIVE_MENUS__||!handler)return;
  const publish=()=>handler.postMessage({version:1,enabled:enabledMenuCommands(menuContext())}),command=(event:Event)=>{if(event instanceof CustomEvent)void executeMenuCommand(event.detail,menuContext());};const off=[controller.subscribe(publish),chat.subscribe(publish),build.subscribe(publish),themeController.subscribe(publish)];const observer=new MutationObserver(publish);observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open','data-state'],childList:true});window.addEventListener('zer0:menu',command);window.addEventListener('zer0:menu-ready',publish);publish();return()=>{off.forEach(f=>f());observer.disconnect();window.removeEventListener('zer0:menu',command);window.removeEventListener('zer0:menu-ready',publish);};
 },[controller,task,chat,build,settingsOpen,openSettings,ownsFocus,visible,conversation?.id]);
 useEffect(()=>{const resize=()=>dispatch({type:'resize',width:root.current?.clientWidth||window.innerWidth});const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(resize);if(root.current)observer?.observe(root.current);resize();window.addEventListener('resize',resize);return()=>{observer?.disconnect();window.removeEventListener('resize',resize);};},[]);
 useEffect(()=>{if(!ownsFocus||!visible)return;const key=(event:KeyboardEvent)=>{if(nativeOwnsShortcut(event,!!(window as Window&{__ZER0_NATIVE_MENUS__?:boolean}).__ZER0_NATIVE_MENUS__))return;if(event.metaKey&&!event.altKey&&!event.shiftKey&&event.key===','){event.preventDefault();if(!document.querySelector('dialog[open], [role="dialog"][data-state="open"]'))openSettings();return;}if(settingsOpen||document.querySelector('dialog[open], [role="dialog"][data-state="open"]')||!event.metaKey||event.altKey||event.shiftKey)return;const key=event.key.toLowerCase();if(!['n','o','k'].includes(key))return;event.preventDefault();dispatch({type:'close-overlay'});if(key==='n'||key==='o')void executeMenuCommand({command:key==='n'?'newChat':'openProject'},menuContext());if(key==='k'&&!menuContext().blocked)controller.setScreen('search');};document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key);},[controller,chat,settingsOpen,openSettings,ownsFocus,visible]);
 useEffect(()=>{if(ownsFocus&&visible&&state.localChatRevision>focused.current&&!overlay){composer.current?.focus();focused.current=state.localChatRevision;}},[state.localChatRevision,overlay,ownsFocus,visible]);
 useEffect(()=>{if(!overlay||!ownsFocus||!visible)return;const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;const drawer=root.current?.querySelector<HTMLElement>(overlay==='navigation'?'.zer0-navigation':'.zer0-context');const items=()=>Array.from(drawer?.querySelectorAll<HTMLElement>('button:not(:disabled),[tabindex="0"]')??[]);(items()[0]??drawer)?.focus();const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();dispatch({type:'close-overlay'});}else if(e.key==='Tab'){const first=items()[0]??drawer,last=items().at(-1)??drawer;if(e.shiftKey&&(document.activeElement===first||document.activeElement===drawer)){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}};document.addEventListener('keydown',key);return()=>{document.removeEventListener('keydown',key);if(opener?.isConnected)opener.focus();};},[overlay,ownsFocus,visible]);
 if(!studioContentAllowed()&&!accessState.enabled)return <div ref={root} className="zer0-shell zer0-conversation-shell" data-layout={presentation.layout} data-navigation={panels.navigation} data-context="hidden"><a href={`#${stageId}`} className="zer0-skip-link">Skip to conversation</a><header className="zer0-chrome"><div className="zer0-chrome-context"><div className="zer0-chrome-brand"><strong>ZER0</strong></div><span className="zer0-chrome-workspace">Chat</span></div><div className="zer0-chrome-actions"><div className="zer0-backend-status" aria-label="Backend and model status"><span className="zer0-connection-dot"/><div><span>{accessState.sessionEnded?SESSION_ENDED_STATUS:'Waiting for zeroOS'}</span></div></div>{!accessState.sessionEnded&&<button className="zer0-icon-button" aria-label="Reconnect and refresh reads" title="Reconnect and refresh reads" onClick={()=>void revalidateStudioAccess('content')}><RefreshCw size={17}/></button>}<button className="zer0-icon-button" aria-label="Settings" disabled><Settings size={18}/></button><button className="zer0-icon-button" aria-label="Toggle navigation" onClick={()=>dispatch({type:'toggle-navigation'})}><PanelLeft size={18}/></button></div></header><div className="zer0-body"><NavigationSidebar panelId={navigationId} compact={panels.navigation==='compact'} overlay={false} inert conversationShell onToggle={()=>dispatch({type:'toggle-navigation'})}/><main id={stageId} className="zer0-stage" role="status"><header className="zer0-task-header"><h1>New Chat</h1></header><p>{accessState.sessionEnded?sessionEndedDirections():'Waiting for zeroOS to start'}</p></main></div></div>;
 if(!studioContentAllowed()&&!checking)return <div ref={root} className="zer0-shell zer0-conversation-shell"><header className="zer0-chrome"><div className="zer0-chrome-context"><strong>ZER0</strong></div></header><main className="zer0-stage" role="status"><h1>Content paused</h1><p>{accessState.message}</p><p>Use the trusted local controller for fresh entry or recovery. No content is displayed.</p><button onClick={()=>{pauseStudioContent();void revalidateStudioAccess('content');}}>Check access again</button></main></div>;
 const reviewPanel=showReview?<ConversationContext panelId={contextId} state={chatState} buildState={buildState} build={build} tab={presentation.tab} onSelectTab={tab=>dispatch({type:'select-tab',tab})} overlay={overlay==='context'} reviewFocus={reviewFocus} filePanel={fileConversation?files:null} askForChanges={{enabled:chatState.phase==='idle'&&!chatState.active,run:text=>{chat.prefillTurn(text);if(overlay==='context')dispatch({type:'close-overlay'});requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.zer0-chat-composer textarea')?.focus());}}} onClose={()=>dispatch({type:'close-context'})}/>:null;
 return <ProtectedPresentation.Provider value={checking}><div ref={root} inert={checking||undefined} aria-busy={checking||undefined} className="zer0-shell zer0-conversation-shell" data-layout={presentation.layout} data-navigation={panels.navigation} data-context={codingContext&&panels.context&&presentation.layout==='desktop'?'column':'hidden'}><ReviewGatesContext.Provider value={gates}><a href={`#${stageId}`} className="zer0-skip-link">Skip to conversation</a><header className="zer0-chrome" inert={!!overlay}><div className="zer0-chrome-context"><div className="zer0-chrome-brand"><strong>{experienceLabel(conversation?.experience??chatState.experienceForNew)}</strong></div><span className="zer0-chrome-workspace">{conversation?.codingProjectRef?buildState.projects.find(p=>p.id===conversation.codingProjectRef!.codingProjectId)?.name??'Coding project':'Chat'}</span></div><div className="zer0-chrome-actions"><div className="zer0-backend-status" aria-label="Backend and model status"><span className={`zer0-connection-dot ${verifiedConnection(state.connection)?'is-connected':''}`}/><div><span>{connectionHeadline(diagnostics,nativeStartup)}</span></div></div><button className="zer0-icon-button" aria-label="Reconnect and refresh reads" title="Reconnect and refresh reads" disabled={state.connection.status==='loading'} onClick={()=>void controller.connect().then(()=>chat.refresh())}><RefreshCw size={17}/></button><button className="zer0-icon-button" aria-label="Settings" title="Settings · ⌘," onClick={()=>openSettings()}><Settings size={18}/></button><button className="zer0-icon-button" aria-label="Toggle navigation" aria-expanded={panels.navigation==='expanded'} aria-controls={navigationId} onClick={()=>dispatch({type:'toggle-navigation'})}><PanelLeft size={18}/></button></div></header><div className="zer0-body" data-right-column={rightColumn??undefined} style={{'--zer0-right-width':presentation.rightWidth+'px'} as CSSProperties}>
 <NavigationSidebar panelId={navigationId} working={working} compact={panels.navigation==='compact'} overlay={overlay==='navigation'} inert={overlay==='context'} controller={controller} state={state} chat={chat} conversations={chatState} admissionPending={buildState.busy} workingConversations={buildState.activeConversationIds} onNavigate={()=>dispatch({type:'close-overlay'})} onToggle={()=>dispatch({type:'toggle-navigation'})} onCreateProject={()=>{setProjectIntent(v=>({id:null,create:v.create+1}));controller.setScreen('projects');}} onOpenProject={id=>{setProjectIntent(v=>({...v,id}));controller.setScreen('projects');}}/>
 <main id={stageId} className="zer0-stage" tabIndex={-1} inert={!!overlay}><header className="zer0-task-header"><div><h1>{title}</h1>{chatScreen&&chatState.experienceForNew==='zer0'&&<WorkingFolderIndicator folder={workFolder} enabled={chat.canChooseWorkingFolder()} onChoose={()=>void chat.chooseWorkingFolder()}/>}
 </div>{!!files.panel.tabs.length&&<FilePanelToggle controller={files} shown={showFiles} panelId={filePanelId}/>}</header><div className="zer0-stage-scroll" ref={transcriptScroll.ref} onScroll={transcriptScroll.onScroll}>{state.connection.error&&<p className="zer0-read-error" role="alert">{state.connection.error.message}</p>}{state.screen==='projects'&&chatState.startingCoding==='chat'&&!chatState.stale?<CodingStarting kind="chat" empty/>:state.screen==='projects'?<ConversationProjects key={chatState.experienceForNew} chat={chat} state={chatState} build={build} buildState={buildState} online={state.connection.status==='online'} initialProjectId={projectIntent.id} createRequested={projectIntent.create} onCreateHandled={()=>setProjectIntent(value=>({...value,create:0}))}/>:<ConversationWorkspace chat={chat} state={chatState} build={build} buildState={buildState} screen={state.screen} query={state.query} filePanel={fileConversation?files:null}/>}</div>{state.screen==='search'&&<label className="zer0-saved-search">Search saved chats<input value={state.query} onChange={e=>controller.setQuery(e.target.value)}/></label>}{chatScreen&&transcriptScroll.showJump&&<button className="zer0-jump-latest" onClick={transcriptScroll.jump}>Jump to latest</button>}{chatScreen&&<ConversationComposer fieldId={viewId?`${viewId}-draft`:undefined} chat={chat} state={chatState} navigation={controller} nav={state} build={build} input={composer} dictation={dictation} dictationState={dictationState} taskState={taskState} activity={composerActivity({connected:verifiedConnection(state.connection),working})} saved={saved}/>}</main>
 {rightColumn&&<RightColumn kind={rightColumn} width={presentation.rightWidth} onWidth={width=>dispatch({type:'resize-right',width})}>
  {rightColumn==='files'&&fileConversation?<CodingFilePanel controller={files} id={filePanelId} conversationId={fileConversation}
  build={build} buildState={buildState} shortcuts={ownsFocus&&visible&&!settingsOpen}/>:reviewPanel}
 </RightColumn>}
 {showReview&&overlay==='context'&&reviewPanel}{overlay&&<button className="zer0-overlay-backdrop" aria-label="Close presentation drawer" tabIndex={-1} onClick={()=>dispatch({type:'close-overlay'})}/>}</div>
 <BuildReviewDialog controller={build} state={buildState} exclude={REVIEW_PANEL_ACTIONS}/><ProjectReviewDialog controller={controller} state={state}/>{settingsOpen&&<SettingsDrawer stageId={stageId} titleId={viewId?`${viewId}-settings-title`:undefined} initialSection={settingsSection} recoveryTools={<SeedControls recovery chat={chat} state={chatState} build={build} buildState={buildState}/>} codingContext={codingContext} connection={state.connection} diagnostics={diagnostics} nativeStartup={nativeStartup} readiness={taskState.readiness} loading={taskState.readinessLoading} presentation={presentation} dictation={dictationState} onRefreshDictation={()=>void dictation.refreshCapabilities()} onClose={()=>setSettingsOpen(false)} onReconnect={()=>void controller.connect().then(()=>chat.refresh())} onToggleNavigation={()=>{setSettingsOpen(false);dispatch({type:'toggle-navigation'});}} onToggleContext={()=>{setSettingsOpen(false);dispatch({type:'toggle-context'});}}/>}
 </ReviewGatesContext.Provider></div></ProtectedPresentation.Provider>;
}

function initialConversationAccess(){if(typeof window==='undefined')return 'user';const params=new URLSearchParams(window.location.hash.slice(1)),raw=params.get('access'),access=raw==='admin'||raw==='advanced'?raw:'user';return access;}
