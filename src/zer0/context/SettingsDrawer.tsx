import {useEffect,useRef,useState,type ReactNode} from 'react';
import {ChevronRight,FolderLock,Keyboard,Mic,Palette,Radio,SlidersHorizontal} from 'lucide-react';
import type {Presentation} from '../presentation';
import {ModelStatusDetails,modelStatusLabel,type ModelStatusProps} from './ModelStatusMenu';
import type {DictationState} from '../dictation/controller';
import {ThemeSettings} from './ThemeSettings';
import type {SettingsSection} from '../nativeHost';
import {ConnectionDiagnostics} from './ConnectionDiagnostics';
import {InstallationDiagnostics} from './InstallationDiagnostics';
import {connectionSummary,operationalTitle,type ConnectionProjection,type NativeStartupStatus} from '../state/connectionDiagnostics';
import {AccessSettings} from './AccessSettings';
import {CODEX_COPY} from '../chat/codexCopy';
/** HTML dialog supplies modal focus containment/Escape. Restore the actual opener on unmount. */
export function openSettingsDialog(dialog: Pick<HTMLDialogElement,'showModal'>, opener: Pick<HTMLElement,'isConnected'|'focus'> | null, fallback:()=>void) {
  dialog.showModal();
  return () => { if(opener?.isConnected)opener.focus();else fallback(); };
}
type DismissTarget={getBoundingClientRect:()=>Pick<DOMRect,'left'|'top'|'right'|'bottom'>;querySelector:(selector:string)=>unknown};
type CancelEvent={currentTarget:DismissTarget;preventDefault:()=>void};
type DismissEvent=CancelEvent&{target:unknown;clientX:number;clientY:number};
/** A pending inline confirmation (e.g. revoke a folder) keeps Settings open; only Close Settings leaves it. */
const PENDING_CONFIRMATION='.zer0-access-confirm';
/** Backdrop click and Escape close Settings. A click counts as backdrop only when both press and release land
 *  outside the panel, so text selection or a drag from inside never dismisses it. */
export function settingsDismissal(onClose:()=>void) {
  let pressedOutside=false;
  const outside=(event:DismissEvent)=>{if(event.target!==event.currentTarget)return false;const box=event.currentTarget.getBoundingClientRect();return event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom;};
  const blocked=(event:CancelEvent)=>!!event.currentTarget.querySelector(PENDING_CONFIRMATION);
  return {
    onPointerDown:(event:DismissEvent)=>{pressedOutside=outside(event);},
    onClick:(event:DismissEvent)=>{const dismiss=pressedOutside&&outside(event)&&!blocked(event);pressedOutside=false;if(dismiss)onClose();},
    onCancel:(event:CancelEvent)=>{event.preventDefault();if(!blocked(event))onClose();},
    onClose,
  };
}
export function SettingsDrawer(props:ModelStatusProps & {stageId?:string;titleId?:string;recoveryTools?:ReactNode;codingContext?:boolean;presentation:Presentation;diagnostics?:ConnectionProjection;nativeStartup?:NativeStartupStatus|null;initialSection?:SettingsSection;onClose:()=>void;onToggleNavigation:()=>void;onToggleContext:()=>void;onReconnect:()=>void;dictation?:DictationState;onRefreshDictation?:()=>void}) {
  const {connection,presentation,onClose,onToggleNavigation,onToggleContext,onReconnect}=props;
  const capability=props.dictation?.capability;
  const [recoveryOpen,setRecoveryOpen]=useState(false);
  // Access reads (including managed usage measurement) start only when the Owner opens the section.
  const [accessOpen,setAccessOpen]=useState(props.initialSection==='access');
  const backendStatus=props.diagnostics?connectionSummary(props.diagnostics,props.nativeStartup??null):connection.status==='online'?operationalTitle(connection.observation?.lifecycle??'unknown'):connection.status==='loading'?'Connecting to zeroOS':connection.status==='offline'?'Waiting for zeroOS backend':'Waiting for zeroOS';
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    if(!dialog.current)return;
    return openSettingsDialog(dialog.current,opener,()=>document.getElementById(props.stageId??'zer0-stage')?.focus());
  },[]);
  useEffect(()=>{
    if(!props.initialSection || !dialog.current)return;
    const section=dialog.current.querySelector<HTMLDetailsElement>(`details[data-section="${props.initialSection}"]`);
    if(section){section.open=true;if(props.initialSection!=='general')section.scrollIntoView?.({block:'nearest'});}
    if(props.initialSection==='connection') {
      const diagnostics=dialog.current.querySelector<HTMLDetailsElement>('[data-diagnostics]');if(diagnostics)diagnostics.open=true;
    }
  },[props.initialSection]);
  // One policy per open Settings; it always calls the latest onClose (the shell passes a fresh closure each render).
  const latestClose=useRef(onClose);latestClose.current=onClose;
  const [dismissal]=useState(()=>settingsDismissal(()=>latestClose.current()));
  return <dialog ref={dialog} className="zer0-settings" aria-labelledby={props.titleId??'zer0-settings-title'} onPointerDown={dismissal.onPointerDown} onClick={dismissal.onClick} onCancel={dismissal.onCancel} onClose={dismissal.onClose}>
    <header><div><span className="zer0-eyebrow">ZER0 · LOCAL</span><h2 id={props.titleId??'zer0-settings-title'}>Settings</h2></div><button type="button" autoFocus onClick={onClose}>Close Settings</button></header>
    <div className="zer0-settings-groups">
      <details className="zer0-settings-group" data-section="general" open>
        <summary><SlidersHorizontal size={17} aria-hidden="true"/><span className="zer0-settings-section-title">General / Presentation</span><span className="zer0-settings-section-caption">Navigation and context</span><ChevronRight className="zer0-settings-chevron" size={16} aria-hidden="true"/></summary>
        <section aria-label="Presentation" className="zer0-settings-section-body">
          <div className="zer0-settings-control-row"><div><h3>Navigation</h3><p className="zer0-source-caption">Chats and Projects</p></div><button type="button" onClick={onToggleNavigation}>{presentation.layout==='compact'?'Open navigation':presentation.navigationCollapsed?'Expand navigation':'Collapse navigation'}</button></div>
          {props.codingContext!==false&&<div className="zer0-settings-control-row"><div><h3>Context rail</h3><p className="zer0-source-caption">Conversation and draft details</p></div><button type="button" onClick={onToggleContext}>{presentation.layout!=='desktop'?'Open context rail':presentation.contextCollapsed?'Show context rail':'Hide context rail'}</button></div>}
          {props.recoveryTools&&<div><button type="button" onClick={()=>setRecoveryOpen(v=>!v)}>Recovery / restored work tools</button>{recoveryOpen&&props.recoveryTools}</div>}
        </section>
      </details>
      <details className="zer0-settings-group" data-section="access" open={props.initialSection==='access'||undefined} onToggle={event=>setAccessOpen(event.currentTarget.open)}>
        <summary><FolderLock size={17} aria-hidden="true"/><span className="zer0-settings-section-title">{CODEX_COPY.workingFolder.settings}</span><ChevronRight className="zer0-settings-chevron" size={16} aria-hidden="true"/></summary>
        <section aria-label="ZER0 settings" className="zer0-settings-section-body">{accessOpen&&<AccessSettings online={connection.status==='online'}/>}</section>
      </details>
      <details className="zer0-settings-group" data-section="themes" open>
        <summary><Palette size={17} aria-hidden="true"/><span className="zer0-settings-section-title">Themes</span><span className="zer0-settings-section-caption">Independent ZER0 choice</span><ChevronRight className="zer0-settings-chevron" size={16} aria-hidden="true"/></summary>
        <section aria-label="Themes" className="zer0-settings-section-body"><ThemeSettings/>
          <details><summary>Theme compatibility</summary><p>ZER0 keeps its own theme when the zeroOS theme changes.</p></details>
        </section>
      </details>
      <details className="zer0-settings-group" data-section="connection">
        <summary><Radio size={17} aria-hidden="true"/><span className="zer0-settings-section-title">Connection / Model</span><span className="zer0-settings-section-caption">{backendStatus} · {modelStatusLabel(props)}</span><ChevronRight className="zer0-settings-chevron" size={16} aria-hidden="true"/></summary>
        <div className="zer0-settings-section-body zer0-settings-connection-grid">
      <section aria-label="Connection details"><h3>Connection</h3>
        <dl className="zer0-record-facts"><dt>ZER0 connection</dt><dd>{backendStatus}</dd>
          <dt>Lifecycle</dt><dd>{connection.observation?.lifecycle??'Unavailable'}{connection.observation&&connection.status!=='online'?' · last verified, stale':''}</dd>
          <dt>AI admission</dt><dd>{connection.status==='online'&&connection.observation?connection.observation.serviceAdmissionOpen?'Lifecycle accepting requests':'Lifecycle not accepting requests':'Unavailable'}</dd>
        </dl>
        <button type="button" disabled={connection.status==='loading'} onClick={onReconnect}>Reconnect and refresh reads</button>
        {props.diagnostics&&<ConnectionDiagnostics value={props.diagnostics} native={props.nativeStartup??null}/>}
        {connection.status==='online'&&<InstallationDiagnostics/>}
        <details data-diagnostics><summary>Connection diagnostics</summary><dl className="zer0-record-facts"><dt>UI origin</dt><dd>http://127.0.0.1:8080/zer0.html</dd><dt>API origin</dt><dd>http://127.0.0.1:8787</dd></dl>
          <p>Local HttpOnly-cookie session. Reconnect refreshes reads; it does not start services, load a model or replay a request.</p>
        </details>
      </section>
      <section aria-label="Current model and runtime"><h3>Model and runtime</h3>
        <p className="zer0-settings-value">{modelStatusLabel(props)}</p>
        <details><summary>Runtime and qualification details</summary><ModelStatusDetails {...props}/></details>
      </section>
        </div>
      </details>
      <details className="zer0-settings-group" data-section="dictation" open>
        <summary><Mic size={17} aria-hidden="true"/><span className="zer0-settings-section-title">Dictation</span><span className="zer0-settings-section-caption">Local · click to start / stop</span><ChevronRight className="zer0-settings-chevron" size={16} aria-hidden="true"/></summary>
      <section aria-label="Local dictation" className="zer0-settings-section-body"><h3>Local dictation</h3>
        {capability?<><dl className="zer0-record-facts zer0-dictation-facts"><dt>Offline capability</dt><dd>{capability.available&&capability.offline?'Available':'Not available'}</dd><dt>Locale</dt><dd>{capability.locale}</dd><dt>Microphone permission</dt><dd>{capability.microphone}</dd><dt>Speech permission</dt><dd>{capability.speech}</dd></dl>{capability.reason&&<p className="zer0-source-caption">{capability.reason}</p>}</>:<p>Not available: native offline capability has not been established.</p>}
        <p>Click the microphone or press ⌥Space in the composer to begin; repeat to finish. Provisional text appears live. Escape cancels. Edit the transcript, then Send explicitly.</p>
        {props.onRefreshDictation&&<button type="button" onClick={props.onRefreshDictation}>Refresh dictation capability</button>}
        <details><summary>Privacy and capture limits</summary>
          <dl className="zer0-record-facts"><dt>Provider</dt><dd>{capability?.providerId??'No native provider'}</dd></dl>
          <p>Audio is processed locally by installed on-device speech recognition, held only for capture and not saved. No cloud fallback or download. Normal macOS consent is requested only when you explicitly start dictation with the microphone or ⌥Space. Escape, focus loss or chat changes cancel capture. Transcript is editable draft text; it never presses Send.</p>
          <p>English (en-US) requires installed offline support. Capture is limited to 60 seconds, with up to 12 seconds for final processing. Drafting and dictation do not depend on the coding model.</p>
        </details>
      </section>
      </details>
      <details className="zer0-settings-group" data-section="shortcuts">
        <summary><Keyboard size={17} aria-hidden="true"/><span className="zer0-settings-section-title">Shortcuts / About</span><span className="zer0-settings-section-caption">Keyboard and local interface</span><ChevronRight className="zer0-settings-chevron" size={16} aria-hidden="true"/></summary>
        <div className="zer0-settings-section-body">
      <section aria-label="Shortcuts"><h3>Shortcuts</h3><dl className="zer0-record-facts zer0-shortcut-facts"><dt>⌘N</dt><dd>New Chat when available</dd><dt>⌘O</dt><dd>Open Project… when available</dd><dt>⌘K</dt><dd>Search saved chats</dd><dt>↵</dt><dd>Send when eligible (⌘↵ also sends)</dd><dt>⇧↵</dt><dd>New line in the message</dd><dt>⌥Space</dt><dd>Start / stop local dictation in the composer when available</dd><dt>⌘,</dt><dd>Settings</dd><dt>Escape</dt><dd>Close a dialog or cancel dictation</dd></dl>
        <details><summary>Native app shortcuts</summary><p>⌘W Hide window · ⌘Q Quit ZER0 independently · ⇧⌘Z Redo · ⌘M Minimize</p></details>
      </section>
      <section aria-label="About ZER0" className="zer0-settings-about"><h3>About ZER0</h3><p>ZER0 is the local zeroOS task interface. The trusted backend owns execution, permissions and retained history.</p>
        <details><summary>Closing and quitting</summary><p>Closing the window hides it. Running tasks continue. Quit closes only ZER0. Active or uncertain tasks and unsaved local input require confirmation; zeroOS services remain independent.</p></details>
      </section>
        </div>
      </details>
    </div>
  </dialog>;
}
