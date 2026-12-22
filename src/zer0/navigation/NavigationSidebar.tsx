import {experienceLabel} from '../../../shared/contracts/conversationExperience';
import type {ConversationController,ConversationState} from '../state/conversationController';
import { ZER0Orb } from '../identity/ZER0Orb';
import { RowLight } from '../identity/RowLight';
import { SelectionLens } from '../../components/zeroos/primitives';
import { verifiedConnection, visibleRecentRows, type RecentActivityState } from '../state/recentActivityController';
import { Folder, Hammer, History, ListTodo, PanelLeftClose, PanelLeftOpen, Plus, Search, X } from 'lucide-react';

import { canStartNewChat, selectedProjectPath, selectedWorkspace, type NavigationController, type NavigationState } from '../state/presentation';
import { requestTitle } from './NavigationWorkspace';
import {ConversationOrganizer} from './ConversationOrganizer';
import {InboxList} from './InboxList';
import type {InboxTaskRow} from './inboxGroups';
import {INBOX_COPY} from './inboxCopy';

interface NavigationSidebarProps {
  panelId?:string;
  onCreateProject?:()=>void;
  onOpenProject?:(id:string)=>void;
  chat?:ConversationController;
  conversations?:ConversationState;
  admissionPending?: boolean;
  workingConversations?: readonly string[];
  recentActivity?: RecentActivityState;
  compact: boolean;
  overlay: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
  inert?: boolean;
  controller?: NavigationController;
  state?: NavigationState;
  /** Observed task activity owned by the caller; decoration only, never authority. */
  working?: boolean;
  /** ZER0 conversation shell before Conversations load: same New Chat/History/Search set as with `chat`, no Build, Tasks or Projects. */
  conversationShell?: boolean;
  /** B12 Build catalog rows for the state-grouped inbox. */
  inboxTasks?: readonly InboxTaskRow[];
  /** Catalog/list failure — UI always shows INBOX_COPY.error, never this raw text. */
  inboxError?: string | null;
  inboxSelectedId?: string | null;
  onSelectInboxTask?: (id: string) => void;
}
/** First match in page order: an open screen (History, Search…), then the selected chat or task;
 *  the always-current New Chat entry is only the fallback. */
const LENS_PRIORITY = '.zer0-nav-action:not(.is-primary)[aria-current="page"], .zer0-chat-row-title[aria-current="page"], .zer0-chat-organize-row[aria-current="page"], .zer0-recent-rows button[aria-current="page"]';
const navigation = [
  { label: 'New Chat', icon: Plus, shortcut: '⌘N', primary: true },
  { label: 'Build', icon: Hammer },
  { label: 'Projects', icon: Folder },
  { label: 'Tasks', icon: ListTodo },
  { label: 'History', icon: History },
  { label: 'Search', icon: Search, shortcut: '⌘K' },
];

export function NavigationSidebar({panelId="zer0-navigation", compact, overlay, onToggle, onNavigate, inert, controller, state, admissionPending, workingConversations, recentActivity, chat, conversations,onCreateProject,onOpenProject, working, conversationShell, inboxTasks, inboxError, inboxSelectedId, onSelectInboxTask }: NavigationSidebarProps) {
  const conversationNav = !!chat || !!conversationShell;
  const project = state && !conversationNav ? selectedWorkspace(state) : null;
  const path = state && !conversationNav ? selectedProjectPath(state) : null;
  const recent = state && !conversationNav ? visibleRecentRows(state) : [];
  const ready = !!controller && !!state && state.connection.status !== 'idle';
  const navigate = (label: string) => {
    if (!controller) return;
    onNavigate?.();
    if (label === 'New Chat') { if(chat)chat.newChat();else void controller.newChat(); }
    else controller.setScreen(label.toLowerCase() as 'projects' | 'tasks' | 'history' | 'search' | 'build');
  };
  const collapsed = compact && !overlay;
  const toggleLabel = overlay ? 'Close navigation' : collapsed ? 'Expand navigation' : 'Collapse navigation';
  return (
    <aside id={panelId} className={`zer0-navigation ${collapsed ? 'is-compact' : ''} ${overlay ? 'is-overlay' : ''}`}
      data-conversation-nav={conversationNav||undefined} role={overlay ? 'dialog' : undefined} aria-modal={overlay ? true : undefined} aria-label="Navigation" tabIndex={-1} inert={inert}>
      {!conversationNav&&<SelectionLens selector='[aria-current="page"]' priority={LENS_PRIORITY} />}
      <div className="zer0-nav-brand">
        <ZER0Orb moving={verifiedConnection(state?.connection)} working={working ?? Object.values(recentActivity?.working ?? {}).some(Boolean)} />
        {!collapsed && <div>{chat&&conversations?<details className="zer0-experience-selector"><summary>{experienceLabel(conversations.experienceForNew)} <span aria-hidden="true">⌄</span></summary><div className="zer0-experience-options" aria-label="Mode"><small>Mode · history and new chats</small>{(['zeroos','zer0'] as const).map(experience=><button type="button" key={experience} disabled={conversations.phase!=='idle'||!!conversations.active||!chat.canNavigate()} aria-pressed={conversations.experienceForNew===experience} onClick={event=>{chat.setExperience(experience);event.currentTarget.closest('details')?.removeAttribute('open');}}><strong>{experienceLabel(experience)}</strong><span>{experience==='zeroos'?'Create, learn and explore':'Build, debug and ship'}</span></button>)}</div></details>:<><strong>ZER0</strong><span>Build, debug and ship</span></>}</div>}
      </div>
      <button type="button" className="zer0-icon-button zer0-nav-toggle" aria-label={toggleLabel} title={toggleLabel}
        aria-expanded={!collapsed} aria-controls={panelId} onClick={onToggle}>
        {overlay ? <X /> : collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
      </button>
      <nav aria-label="Main navigation" className="zer0-nav-actions">
        {(conversationNav?navigation.filter(item=>!['Build','Tasks','Projects'].includes(item.label)):navigation).map(({ label, icon: Icon, shortcut, primary }) => (
          <button key={label} type="button" className={`zer0-nav-action ${primary ? 'is-primary' : ''}`} disabled={label === 'New Chat' ? chat?!chat.canOpenNewChat()||admissionPending:admissionPending || !controller || !state || !canStartNewChat(state) : !ready}
            aria-label={label} aria-current={state?.screen === label.toLowerCase() || label === 'New Chat' && state?.screen === 'task' && !(conversationNav?conversations?.selectedId:state.selection.executionId) ? 'page' : undefined} onClick={() => navigate(label)} title={label === 'New Chat' ? 'Start a new chat; no request is submitted' : label}>
            <span className="zer0-nav-icon"><Icon size={18} /></span>
            {!collapsed && <><span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}</>}
          </button>
        ))}
      </nav>
      {!collapsed && !conversationNav && (inboxTasks !== undefined || inboxError) && <InboxList tasks={inboxTasks ?? []} error={inboxError ? INBOX_COPY.error : null} selectedId={inboxSelectedId} disabled={!!admissionPending} onSelect={(id)=>{onNavigate?.();onSelectInboxTask?.(id);}}/>}
      {!collapsed && chat && conversations && <div className="zer0-navigation-scroll">
        <ConversationOrganizer key={conversations.experienceForNew} chat={chat} state={conversations} admissionPending={admissionPending} workingConversations={workingConversations} onNavigate={onNavigate} onOpenProjects={()=>controller?.setScreen('projects')} onCreateProject={onCreateProject} onOpenProject={onOpenProject}/>
      </div>}
      {!collapsed && !conversationNav && inboxTasks === undefined && !inboxError && <section className="zer0-recents" aria-label="Recent Tasks">
        <div className="zer0-section-label">Recent Tasks</div>
        {recent.length ? <div className="zer0-recent-rows">{recent.map(row => <button key={row.turnId} type="button" aria-current={row.executionId === state?.selection.executionId ? 'page' : undefined} disabled={!row.executionId} onClick={() => void (async () => {
          if (!controller) return;
          onNavigate?.();
          if (row.threadId !== state?.selection.threadId) await controller.selectThread(row.threadId);
          if (row.executionId && controller.getSnapshot().selection.threadId === row.threadId) await controller.selectExecution(row.executionId);
        })()}><RowLight moving={!!row.executionId && recentActivity?.working[row.executionId] === true}/><Folder size={16} aria-hidden="true"/><span className="zer0-recent-body"><span>{requestTitle(row.requestPreview)}</span><small>{row.outcome ?? row.phase ?? row.turnState}</small></span></button>)}<span className="zer0-view-description">From loaded thread history</span></div>
          : <div className="zer0-nav-empty"><History size={18} aria-hidden="true" /><p>No task previews loaded</p><span>Browse threads to load task history.</span></div>}
      </section>}
      {project && <div className="zer0-workspace-summary" aria-label="Active Project summary" title={path ?? project.label}>
        <span className="zer0-workspace-icon"><Folder size={19} aria-hidden="true" /></span>
        {!collapsed && <div><strong>{project.label}</strong><span>{path ?? 'Path not supplied by product read'}</span></div>}
      </div>}
    </aside>
  );
}
