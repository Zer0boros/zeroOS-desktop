import {clientDeviceLabel} from '../../shared/contracts/clientDevice.js';
import {ConversationRow} from './conversationRow';
import {PersonalLifecycleLabel, PersonalRecentlyDeleted} from './personalRecovery';
import {PersonalImagine,useImagineController} from './personalImagine';
import type {ImagineSnapshot} from './personalImagineClient';
import type {PersonalImagineConversation} from '../../shared/contracts/personalImagine';
import { PersonalBioVault } from './personalBioVault';
import { PersonalMemory } from './personalMemory';
import { PersonalLibrary } from './personalLibrary';
import { CopyAnswerButton } from '../../src/components/zeroos/presentation/CopyAnswer';
import { useChatTailScroll, TAIL_SLACK_PX } from '../../src/components/zeroos/presentation/useChatTailScroll';
import { useChatReducedMotion } from '../../src/components/zeroos/useChatReducedMotion';
import { matchesChatSearch, snippetFor, recentFirst } from '../../src/lib/zeroos/chatListPresentation';
import { AppearanceControls } from '../../src/components/zeroos/presentation/Appearance';
import { applyAppearance, DEFAULT_APPEARANCE } from '../../src/lib/zeroos/appearance';
import { readAppearancePreferences, saveAppearancePreferences, type AppearancePreferences } from './appearancePreferences';
import { PageHeader, Panel } from '../../src/components/zeroos/primitives';
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Image as ImageIcon, Heart, BookOpen, FileText, FolderKanban, Search, Settings2, Users, Activity, Cpu, Logs, MemoryStick, Send, Moon, Sun } from 'lucide-react';
import { ShellCanvas, DesktopSidebar, MainColumn, TopBarFrame, SidebarFrame, SidebarIdentity, NewChatButton, SidebarList, SidebarFooter, IdentityChip, NavButton, CollapseHead } from '../../src/components/zeroos/presentation/Shell';
import { ChatPaneFrame, ChatLayout, ChatContent, ChatEmpty, ChatTranscript, ChatMessageFrame, ChatMessageBody, ComposerSlot, ComposerFrame, ComposerBody, CHAT_INPUT_CLASS } from '../../src/components/zeroos/presentation/Chat';
import { MarkdownMessage } from '../../src/components/zeroos/MarkdownMessage';
import { OwnerStopControl } from '../../src/components/zeroos/OwnerStopControl';
import { Button } from '../../src/components/ui/button';
import { Textarea } from '../../src/components/ui/textarea';
import { Badge } from '../../src/components/ui/badge';
import { parseContext, featuresOf, personalToolAvailable, type VerifiedContext } from './capabilityView';
import { mountPhone, type PhoneShell } from './phoneShell';
import { fitFocusedComposer, type MatchMedia } from './phoneLayout';
import type { PersonalClient } from '../../client/personalClient';
import { PersonalSystem, type SystemPlace } from './personalSystem';
import type { SuperTelemetry } from '../../shared/contracts/helper2Rb3';
type Place = 'chat' | 'history' | 'library' | 'memory' | 'biovault' | 'imagine' | 'projects' | 'users' | SystemPlace | 'settings';
/** Projection only. Existing controls remain the sole draft/save/send owners. */
type Row = {
    id: string;
    title: string;
    state?: 'active'|'archived'|'deleted';
    pinned?: boolean;
    deletedAt?: number;
    purgeAfter?: number;
    unsaved?: boolean;
    updatedAt?: number;
    node: HTMLElement;
    draft: HTMLTextAreaElement;
    send: HTMLButtonElement;
    stop: HTMLButtonElement;
    thinking?: boolean;
    messages: {
        user: boolean;
        text: string;
        notes: string[];
    }[];
};
type Snapshot = {
    scope: number;
    confirmed: boolean;
    entryChat?: string;
    entryKind?: 'chat'|'imagine';
    context: VerifiedContext | null;
    status: string;
    statusOwner?: string;
    availability: string;
    rows: Row[];
    projects: HTMLElement[];
    create: HTMLButtonElement;
    refresh: HTMLButtonElement;
    logout: HTMLButtonElement;
    projectSelect: HTMLSelectElement;
    projectName: HTMLInputElement;
    projectCreate: HTMLButtonElement;
    management: HTMLElement | null;
};
export function personalPlaces(context: VerifiedContext | null): Place[] {
    if (!context)
        return [];
    const f = featuresOf(context), superRead = context.super === true && context.management?.actions.includes('users.list');
    return [...(f.chat ? ['chat', 'history'] as Place[] : []), ...(personalToolAvailable(context,'library') ? ['library'] as Place[] : []), ...(f.projects ? ['projects'] as Place[] : []), ...(personalToolAvailable(context,'memory') ? ['memory'] as Place[] : []), ...(personalToolAvailable(context,'imagine') ? ['imagine'] as Place[] : []), ...(personalToolAvailable(context,'biovault') ? ['biovault'] as Place[] : []), ...(context.super && context.management ? ['users'] as Place[] : []), ...(superRead ? ['models', 'telemetry', 'system-memory', 'logs'] as Place[] : []), 'settings'];
}
/** UI closures cannot invoke a disconnected or superseded controller. */
export function createPresentationFence(confirmed: () => boolean) {
    let scope = 0;
    return { current: () => scope, invalidate: () => ++scope,
        run(at: number, node: HTMLElement | null, action: () => void) {
            if (at !== scope || !confirmed() || (node && !node.isConnected)) return false;
            action(); return true;
        }
    };
}
type Action = (node: HTMLElement | null, action: () => void) => boolean;
type PresentationStore = {
    subscribe: (fn: () => void) => () => void;
    get: () => Snapshot;
    sync: () => void;
    run: (snapshot: Snapshot, node: HTMLElement | null, action: () => void) => boolean;
    selectChat?: (id:string|null,kind?:'chat'|'imagine') => void;
    synchronizeChat?: () => Promise<void>;
    newChat?: () => void;
    committed: (snapshot: Snapshot) => void;
};
const field = (node: HTMLElement) => node.querySelector<HTMLInputElement>('input')!;
function ExistingNode({ node }: {
    node: HTMLElement | null;
}) { const slot = useRef<HTMLDivElement>(null); useLayoutEffect(() => { if (!node || !slot.current)
    return; const parent = node.parentNode, next = node.nextSibling; slot.current.append(node); return () => { if (parent)
    parent.insertBefore(node, next?.parentNode === parent ? next : null); }; }, [node]); return <div ref={slot}/>; }
function EditRow({ node, label, act }: { node: HTMLElement; label: string; act: Action }) {
    const input = field(node), saved = node.querySelector<HTMLTextAreaElement>('.legacy-draft');
    const [value, setValue] = useState(input.value), [text, setText] = useState(saved?.value ?? '');
    useEffect(() => { setValue(input.value); setText(saved?.value ?? ''); }, [input, saved]);
    const save = node.querySelector<HTMLButtonElement>('.save-text') ?? node.querySelector<HTMLButtonElement>('button');
    return <div className="grid gap-2 py-2"><input className="zero-field min-h-10 min-w-0 rounded-md border border-border bg-panel px-3" aria-label={label} value={value} onChange={e => act(input, () => { input.value = e.target.value; setValue(e.target.value); })}/>{saved && <Textarea aria-label="Saved draft text" value={text} onChange={e => act(saved, () => { saved.value = e.target.value; setText(e.target.value); })}/>}<Button className="justify-self-start" variant="outline" size="sm" disabled={save?.disabled} onClick={() => save && act(save, () => save.click())}>Save</Button></div>;
}
export {navigateConversationMenu} from './conversationRow';
function PersonalChatRow({row,active,onOpen,act}: {row:Row;active:boolean;onOpen:()=>void;act:Action}) {
 const save=row.node.querySelector<HTMLButtonElement>('.save-title');
 const commands=Array.from(row.node.querySelectorAll<HTMLButtonElement>('.chat-pin,.chat-archive,.chat-delete,.chat-restore')).map(button=>({
  key:button.className.replace('chat-',''),label:button.textContent??'',disabled:button.disabled,
  run:()=>act(button,()=>{if(button.className==='chat-delete')button.dataset.deleteConfirmed='true';button.click();})
 }));
 return <ConversationRow row={row} active={active} onOpen={onOpen} admitted={()=>act(row.node,()=>{})}
  onRename={save&&!save.disabled?title=>{act(save,()=>{field(row.node).value=title;save.click();});}:undefined} commands={commands}/>;
}
const searchableRow=(r:Pick<Row,'title'|'messages'>)=>({title:r.title,messages:r.messages.map(m=>({content:m.text}))});
export function personalModelStatus(model: SuperTelemetry['model']) {
    if (!model) return 'Unavailable';
    if (!model.loaded) return 'None loaded';
    return model.model ?? 'Loaded · name unavailable';
}
function PersonalComposer({ row, act }: { row: Row; act: Action }) {
    const input = useRef<HTMLTextAreaElement>(null);
    useLayoutEffect(() => input.current ? fitFocusedComposer(input.current) : undefined, []);
    // The controller owns the text. Only the composer needs to render after typing.
    const [, refreshDraft] = React.useReducer((revision: number) => revision + 1, 0);
    const click = (button: HTMLButtonElement) => act(button, () => button.click());
    return <ComposerSlot><ComposerFrame working={!row.stop.hidden}><ComposerBody>
        <div className="flex min-w-0 flex-1 items-center gap-2">
            <Textarea ref={input} autoComplete="off" className={CHAT_INPUT_CLASS + ' flex-1'} aria-label="New message"
                placeholder="Ask anything" rows={1} maxLength={100000}
                value={row.draft.value} disabled={row.draft.disabled}
                onChange={event => {
                    const value = event.currentTarget.value;
                    act(row.draft, () => {
                        row.draft.value = value;
                        row.draft.oninput?.(new Event('input'));
                        refreshDraft();
                    });
                }}
                onKeyDown={event => {
                    if (event.key !== 'Enter' || event.shiftKey) return;
                    event.preventDefault();
                    if (!row.send.disabled) click(row.send);
                }}/>
            {!row.stop.hidden
                ? <OwnerStopControl stopping={row.stop.disabled} onStop={() => click(row.stop)}/>
                : <Button type="button" size="icon-sm" className="zero-chat-send-state shrink-0"
                    aria-label="Send" disabled={row.send.disabled} onClick={() => click(row.send)}>
                    <Send className="size-4"/>
                  </Button>}
        </div>
    </ComposerBody></ComposerFrame></ComposerSlot>;
}

export function clientForToolGrant(client: Pick<PersonalClient,'read'|'write'>, revision: number) {
    if (!Number.isSafeInteger(revision) || revision < 0) throw Error('Tool access could not be confirmed.');
    const grant = '?grant=' + revision;
    return {read: (path:string) => client.read(path + grant), write: (path:string,body:unknown,method='POST',signal?:AbortSignal) => client.write(path + grant,body,method,signal)};
}
/** A tool notice is mirrored globally only while its owning view is not showing it. */
export function personalGlobalStatusVisible(status: Pick<Snapshot,'status'|'statusOwner'>, place: string, imageStatus: string): boolean {
    if (!status.status || status.status === 'Signed in.') return false;
    if (status.statusOwner !== 'imagine') return true;
    return place !== 'imagine' && imageStatus === status.status && imageStatus !== 'Image saved.';
}
export function PersonalInterface({ store, client, onError }: { store: PresentationStore; client: PersonalClient; onError: (error: unknown, presentation?: 'imagine') => void }) {
    const snapshot = useSyncExternalStore(store.subscribe, store.get, store.get);
    useLayoutEffect(() => store.committed(snapshot), [store, snapshot]);
    return <PersonalView key={JSON.stringify([snapshot.context?.principal, snapshot.context?.sessionId, snapshot.context?.features, snapshot.context?.availableFeatures, snapshot.context?.toolGrantRevision, snapshot.context?.management])} s={snapshot} store={store} client={client} onError={onError}/>;
}
const emptyImagine:ImagineSnapshot = {workspace:null,gallery:null,selected:null,selectionVersion:0,draft:'',busy:false,generating:false,status:'',images:{}};
const noImagineSubscription = () => () => {};
const emptyImagineSnapshot = () => emptyImagine;
type ImagineRow = Pick<Row,'id'|'title'|'state'|'pinned'|'deletedAt'|'purgeAfter'|'updatedAt'|'messages'> & {imagine:PersonalImagineConversation};
function PersonalView({ s, store, client, onError }: { s: Snapshot; store: PresentationStore; client: PersonalClient; onError: (error: unknown, presentation?: 'imagine') => void }) {
    const act: Action = (node, action) => store.run(s, node, action);
    const click = (node: HTMLElement) => act(node, () => node.click());
    const [place, setPlace] = useState<Place>(s.entryKind==='imagine'?'imagine':'chat'), [selected, setSelected] = useState<string | null>(null), [selectedState,setSelectedState]=useState('active'), [settingsTab,setSettingsTab]=useState<'appearance'|'data'>('appearance'), [menu, setMenu] = useState(false), [workspaceOpen, setWorkspaceOpen] = useState(true), [systemOpen, setSystemOpen] = useState(true), [query, setQuery] = useState('');
    const [preferences, setPreferences] = useState<AppearancePreferences>(() => { try { return readAppearancePreferences(window.localStorage, s.context?.principal ?? '', window.matchMedia('(prefers-color-scheme: light)').matches); } catch { return readAppearancePreferences(undefined, ''); } });
    const [preferenceNotice, setPreferenceNotice] = useState('');
    const theme = preferences.theme;
    const updatePreferences = (patch: Partial<AppearancePreferences>) => act(null, () => { const next = { ...preferences, ...patch }; setPreferences(next); let saved = false; try { saved = !!s.context && saveAppearancePreferences(window.localStorage, s.context.principal, next); } catch { /* blocked browser storage */ } setPreferenceNotice(saved ? '' : 'Appearance changed for this visit. This browser could not save the preference.'); });
    const setTheme = (theme: 'light' | 'dark') => updatePreferences({ theme });
    const bottom=useRef<HTMLDivElement|null>(null),[followTail,setFollowTail]=useState(true),reducedMotion=useChatReducedMotion();
    const menuButton = useRef<HTMLButtonElement | null>(null), drawer = useRef<HTMLDivElement>(null), beforeCreate = useRef<Set<string> | null>(null);
    const allowed = personalPlaces(s.context), current = allowed.includes(place) ? place : allowed[0], row = s.rows.find(r => r.id === selected&&(r.state??'active')===selectedState) ?? s.rows.find(r=>r.id===s.entryChat&&(r.state??'active')==='active'), identity = s.context?.principal + '\0' + s.context?.sessionId;
    const placeRef=useRef(current);placeRef.current=current;
    const chosen=useRef(false),restored=useRef(false);
    const imagine = useImagineController(allowed.includes('imagine') ? {
        client:clientForToolGrant(client,s.context!.toolGrantRevision!),
        admitted:() => act(null,() => {}),onError:error => {setQuery('');onError(error,'imagine');},
        synchronizeChat:store.synchronizeChat,
        selectionChanged:id=>{if(placeRef.current==='imagine')store.selectChat?.(id,'imagine');}
    } : null,identity + ':' + s.scope + ':' + (s.context?.toolGrantRevision ?? 0),identity + ':' + (s.context?.toolGrantRevision ?? 0));
    const imageState = useSyncExternalStore(imagine?.subscribe ?? noImagineSubscription,imagine?.snapshot ?? emptyImagineSnapshot,imagine?.snapshot ?? emptyImagineSnapshot);
    useChatTailScroll(bottom,identity+'\0'+current+'\0'+(row?.id??''),row?.messages.length,!!row&&!row.stop.hidden,undefined,followTail,reducedMotion);
    useEffect(()=>setFollowTail(true),[row?.id,identity]);
    useEffect(() => { setSelected(null); setQuery(''); setPlace(s.entryKind==='imagine'?'imagine':'chat'); setMenu(false);chosen.current=false;restored.current=false; }, [identity]);
    useEffect(()=>{if(restored.current||chosen.current||s.entryKind!=='imagine'||!imageState.workspace)return;restored.current=true;const id=s.entryChat||null;if(id&&!imageState.workspace.conversations.some(row=>row.id===id&&(row.state??'active')==='active')){imagine?.newChat();return;}imagine?.select(id);},[imageState.workspace,s.entryChat,s.entryKind,imagine]);
    useEffect(() => { if (beforeCreate.current) {
        const created = s.rows.find(r => !beforeCreate.current!.has(r.id));
        if (created) {
            setSelected(created.id);setSelectedState('active');
            beforeCreate.current = null;
        }
    } }, [s.rows]);
    useEffect(() => { if (!s.confirmed) return; document.documentElement.dataset.theme = theme; applyAppearance(document.documentElement, preferences.appearance); return () => { document.documentElement.dataset.theme = 'dark'; applyAppearance(document.documentElement, DEFAULT_APPEARANCE); }; }, [theme, preferences.appearance, s.confirmed]);
    const close = () => { setMenu(false); menuButton.current?.focus(); };
    useEffect(() => { if (!menu)
        return; menuButton.current = document.querySelector<HTMLButtonElement>('[aria-label="Open menu"]'); const first = drawer.current?.querySelector<HTMLButtonElement>('button'); first?.focus(); const key = (event: KeyboardEvent) => { if (event.key === 'Escape') {
        event.preventDefault();
        close();
    } if (event.key === 'Tab') {
        const nodes = Array.from(drawer.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,a,[tabindex="0"]') ?? []);
        const first = nodes[0], last = nodes.at(-1);
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
        }
        else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
        }
    } }; document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key); }, [menu]);
    useEffect(() => { const media = window.matchMedia('(min-width: 1024px)'), changed = () => { if (media.matches)
        setMenu(false); }; media.addEventListener('change', changed); return () => media.removeEventListener('change', changed); }, []);
    const go = (next: Place) => { chosen.current=true;placeRef.current=next;setPlace(next);setMenu(false); };
    const newChat = (useProjectSelection: boolean) => act(s.create, () => {
        if (s.create.disabled) return;
        if(!useProjectSelection&&store.newChat){go('chat');setSelected(null);setSelectedState('active');store.newChat();return;}
        go('chat');
        const draft = s.rows.find(r => r.unsaved);
        if (draft) {setSelected(draft.id);store.selectChat?.(null);}
        else beforeCreate.current = new Set(s.rows.map(r => r.id));
        setSelectedState('active');
        go('chat');
        if (draft && !useProjectSelection) return;
        if (!useProjectSelection) s.projectSelect.value = '';
        s.create.click();
    });
    const nav = (id: Place, label: string, icon: ReactNode) => allowed.includes(id) ? <NavButton key={id} active={current === id} onClick={() => act(null,()=>{go(id);if(id==='imagine')imagine?.newChat();})}>{icon}{label}</NavButton> : null;
    const imageRows:ImagineRow[] = (imageState.workspace?.conversations ?? []).map(source => ({
        id:source.id,title:source.title,state:source.state,pinned:source.pinned,deletedAt:source.deletedAt,purgeAfter:source.purgeAfter,
        updatedAt:source.updatedAt,imagine:source,
        messages:source.messages.map(message => ({user:message.role === 'user',text:message.content,notes:[]}))
    }));
    const allRows:(Row|ImagineRow)[] = [...s.rows,...imageRows].filter(r => r.messages.some(m => m.text.trim())).sort(recentFirst);
    const recentRows = allRows.filter(r => (r.state ?? 'active') === 'active');
    const openRow = (r:Row|ImagineRow) => {
        if ('imagine' in r) {if (act(null,() => {})) {go('imagine');imagine?.select(r.id);}return;}
        act(r.node,() => {setSelected(r.id);setSelectedState(r.state ?? 'active');store.selectChat?.(r.id);go('chat');});
    };
    const renderChatRow = (r:Row|ImagineRow) => {
        if (!('imagine' in r)) return <PersonalChatRow key={r.id} row={r} active={current === 'chat' && row?.id === r.id} act={act} onOpen={() => openRow(r)}/>;
        const editable = (r.state ?? 'active') === 'active';
        const commands = [
            ...(editable ? [{key:'pin',label:r.pinned ? 'Unpin' : 'Pin',disabled:imageState.busy,run:() => {void imagine?.edit(r.id,{kind:'pin',pinned:!r.pinned});}}] : []),
            ...(editable ? ['archive','delete'] as const : r.state === 'archived' ? ['restore','delete'] as const : ['restore'] as const).map(action => ({
                key:action,label:action[0].toUpperCase() + action.slice(1),disabled:imageState.busy,
                run:() => {void imagine?.lifecycle(r.id,action);}
            }))
        ];
        return <ConversationRow key={r.id} row={r} active={current === 'imagine' && imageState.selected === r.id}
            admitted={() => act(null,() => {})} onOpen={() => openRow(r)} commands={commands}
            onRename={editable && !imageState.busy ? title => {void imagine?.edit(r.id,{kind:'rename',title});} : undefined}/>;
    };
    const canRestoreRow = (r:Row|ImagineRow) => 'imagine' in r ? !imageState.busy
        : !!r.node.querySelector<HTMLButtonElement>('.chat-restore') && !r.node.querySelector<HTMLButtonElement>('.chat-restore')!.disabled;
    const restoreRow = (r:Row|ImagineRow) => {
        if (!canRestoreRow(r)) return;
        if ('imagine' in r) {if (act(null,() => {})) void imagine?.lifecycle(r.id,'restore');}
        else {const button=r.node.querySelector<HTMLButtonElement>('.chat-restore');if(button)click(button);}
    };
    const sidebar = (mobile = false) => <SidebarFrame><SidebarIdentity onClose={mobile ? close : undefined}/>{allowed.includes('chat') && <NewChatButton onClick={() => newChat(false)} disabled={s.create.disabled}/>}<SidebarList navigation={<><div className="shrink-0 px-2">{nav('imagine', 'Imagine', <ImageIcon className="size-4"/>)}{nav('history', 'Search chats', <Search className="size-4"/>)}</div>{(allowed.includes('library') || allowed.includes('projects') || allowed.includes('memory') || allowed.includes('biovault')) && <div className="px-2"><CollapseHead label="Workspace" open={workspaceOpen} onToggle={() => setWorkspaceOpen(!workspaceOpen)}/>{workspaceOpen && nav('library', 'Library', <FileText className="size-4"/>)}{workspaceOpen && nav('projects', 'Projects', <FolderKanban className="size-4"/>)}{workspaceOpen && nav('memory', 'Memory', <BookOpen className="size-4"/>)}{workspaceOpen && nav('biovault', 'BioVault', <Heart className="size-4"/>)}</div>}{(allowed.includes('users') || allowed.includes('telemetry')) && <div className="px-2"><CollapseHead label="System" open={systemOpen} onToggle={() => setSystemOpen(!systemOpen)}/>{systemOpen && nav('models', 'Models', <Cpu className="size-4"/>)}{systemOpen && nav('telemetry', 'System', <Activity className="size-4"/>)}{systemOpen && nav('users', 'Users & Access', <Users className="size-4"/>)}{systemOpen && nav('system-memory', 'Memory', <MemoryStick className="size-4"/>)}{systemOpen && nav('logs', 'Logs', <Logs className="size-4"/>)}</div>}</>}><div className="px-2 pt-2 pb-3">{allowed.includes('chat') && <>{[true,false].map(pinned=><React.Fragment key={String(pinned)}>{(!pinned||recentRows.some(r=>r.pinned))&&<p className="px-3 pt-2 pb-1.5 text-[10px] font-medium tracking-[0.16em] text-subtle uppercase">{pinned?'Pinned':'Recents'}</p>}{recentRows.filter(r=>!!r.pinned===pinned).map(renderChatRow)}</React.Fragment>)}</>}</div></SidebarList><SidebarFooter>{nav('settings', 'Settings', <Settings2 className="size-4"/>)}{s.context?.displayName && <div className="zero-profile mt-2 min-w-0"><IdentityChip name={s.context.displayName} where={clientDeviceLabel(typeof navigator==='undefined'?undefined:navigator.userAgent)}/></div>}<Button variant="ghost" size="sm" disabled={s.logout.disabled} onClick={() => click(s.logout)}>Sign out</Button></SidebarFooter></SidebarFrame>;
    const composer = row && (row.state ?? 'active') === 'active'
        ? <PersonalComposer row={row} act={act}/> : null;
    return <ShellCanvas><DesktopSidebar>{sidebar()}</DesktopSidebar>{menu && <div className="lg:hidden"><div className="fixed inset-0 z-50 bg-bg/70" onClick={close}/><div ref={drawer} role="dialog" aria-modal="true" aria-label="Menu" className="zero-sheet fixed inset-y-0 left-0 z-50 h-dvh max-h-dvh w-[min(88vw,20rem)] min-w-0 overflow-hidden border-r border-border bg-surface p-0 shadow-soft">{sidebar(true)}</div></div>}<MainColumn><TopBarFrame onMenu={() => setMenu(true)}><div className="min-w-0 flex-1"><Badge variant="default">zeroOS · signed in</Badge></div><Button variant="ghost" size="icon-sm" className="zero-theme-swap" aria-label={theme === 'dark' ? 'Switch to light' : 'Switch to dark'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun className="size-4"/> : <Moon className="size-4"/>}</Button></TopBarFrame>{personalGlobalStatusVisible(s,current,imageState.status) && <p role="status" className="shrink-0 px-5 py-2 text-xs text-muted">{s.status}</p>}{s.availability && !(current === 'imagine' && s.availability === 'Replies use the local model on the Mac.') && <p role="status" className="shrink-0 px-5 pb-2 text-xs text-muted">{s.availability}</p>}<main className="min-h-0 min-w-0 flex-1 overflow-hidden">{current === 'chat' ? <ChatPaneFrame><ChatLayout empty={!row || row.messages.length === 0}><ChatContent>{!row || row.messages.length === 0 ? <ChatEmpty>{row ? `Hi${s.context?.displayName ? ' ' + s.context.displayName : ''}, what's on your mind?` : 'Choose New chat to start a conversation.'}</ChatEmpty> : <div data-personal-transcript-scroll="" className="min-h-0 flex-1 overflow-y-auto" onScroll={event=>{if(event.target!==event.currentTarget)return;const n=event.currentTarget;setFollowTail(n.scrollHeight-n.scrollTop-n.clientHeight<=TAIL_SLACK_PX);}}><ChatTranscript><div role="region" aria-label="Conversation transcript" tabIndex={0} className="rounded-md pb-8">{row.messages.map((m, i) => <ChatMessageFrame key={i} user={m.user}><ChatMessageBody user={m.user}><div data-transcript-message-content>{m.user ? <p className="whitespace-pre-wrap">{m.text}</p> : <MarkdownMessage content={m.text}/>}</div>{!m.user&&<div data-transcript-noncontent="" className="zero-chat-message-controls flex items-center gap-1 pl-1 text-xs text-subtle"><CopyAnswerButton message={{role:'assistant',content:m.text}} allowed={()=>act(row.node,()=>{})}/></div>}{m.notes.map((note, n) => <p key={n} className="text-xs text-muted">{note}</p>)}</ChatMessageBody></ChatMessageFrame>)}{row.thinking && <p role="status" aria-live="polite" className="text-sm text-muted">Thinking…</p>}<div ref={bottom}/></div></ChatTranscript></div>}</ChatContent>{composer}</ChatLayout></ChatPaneFrame> : current === 'history' ? <div className="h-full overflow-y-auto p-5"><h1 className="mb-4 text-2xl font-semibold">Search chats</h1><input className="zero-field mb-4 w-full rounded-md border border-border bg-panel p-3" aria-label="Search chats" placeholder="Search chats" value={query} onChange={e => setQuery(e.target.value)}/><Button variant="outline" disabled={s.refresh.disabled} onClick={() => click(s.refresh)}>Refresh</Button>{allRows.filter(r=>query.trim()||(r.state??'active')==='active').filter(r => matchesChatSearch(searchableRow(r),query.trim().toLowerCase())).map(r => <div key={r.id} className="border-b border-border py-3">{renderChatRow(r)}<PersonalLifecycleLabel row={r}/>{r.state&&r.state!=='active'&&canRestoreRow(r)&&<Button className="mt-2" size="sm" variant="outline" onClick={()=>restoreRow(r)}>Restore</Button>}{query.trim()&&<p className="truncate text-sm text-muted">{snippetFor(searchableRow(r),query.trim().toLowerCase())}</p>}{!('imagine' in r)&&(r.state??'active')==='active'&&<EditRow node={r.node} label="Conversation title" act={act}/>}</div>)}</div> : current === 'imagine' ? (imagine ? <PersonalImagine key={identity + ':' + s.scope} controller={imagine}/> : null) : current === 'biovault' ? <PersonalBioVault key={identity + ':' + s.scope} client={clientForToolGrant(client,s.context!.toolGrantRevision!)} admitted={() => act(null, () => {})} onError={onError}/> : current === 'memory' ? <PersonalMemory key={identity + ':' + s.scope} client={clientForToolGrant(client,s.context!.toolGrantRevision!)} admitted={() => act(null, () => {})} onError={onError}/> : current === 'library' ? <PersonalLibrary key={identity + ':' + s.scope + ':' + (s.context?.toolGrantRevision??0)} imagine={allowed.includes('imagine')?{client:clientForToolGrant(client,s.context!.toolGrantRevision!),admitted:()=>act(null,()=>{})}:undefined} client={clientForToolGrant(client,s.context!.toolGrantRevision!)} admitted={() => act(null, () => {})} onError={onError}/> : current === 'projects' ? <div className="h-full overflow-y-auto p-5"><h1 className="mb-4 text-2xl font-semibold">Projects</h1>{s.projects.map((node, i) => <EditRow key={i} node={node} label="Project name" act={act}/>)}<div className="mt-5 flex gap-2"><input className="zero-field min-w-0 flex-1 rounded-md border border-border bg-panel p-3" aria-label="New Project name" maxLength={200} value={s.projectName.value} onChange={e => { act(s.projectName, () => { s.projectName.value = e.target.value; store.sync(); }); }}/><Button disabled={s.projectCreate.disabled} onClick={() => click(s.projectCreate)}>Create Project</Button></div>{allowed.includes('chat') && <div className="mt-5"><label>Project for new chat<select className="zero-field ml-3 rounded-md border border-border bg-panel p-2" value={s.projectSelect.value} onChange={e => { act(s.projectSelect, () => { s.projectSelect.value = e.target.value; store.sync(); }); }}>{Array.from(s.projectSelect.options).map(o => <option key={o.value} value={o.value}>{o.textContent}</option>)}</select></label><Button className="ml-3" disabled={s.create.disabled} onClick={() => newChat(true)}>New chat</Button></div>}</div> : current === 'users' ? <div className="h-full overflow-y-auto p-4 sm:p-6 remote-users-access" data-users-access><ExistingNode node={s.management}/></div> : current === 'settings' ? <div className="zero-settings h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6"><PageHeader kicker="Configuration" title="Settings" hint="Preferences and data for your account."/>
<div className="mb-5 flex flex-wrap gap-2" role="tablist" aria-label="Settings">
<Button role="tab" aria-selected={settingsTab==='appearance'} variant={settingsTab==='appearance'?'secondary':'outline'} onClick={()=>setSettingsTab('appearance')}>Appearance</Button>
{allowed.includes('history')&&<Button role="tab" aria-selected={settingsTab==='data'} variant={settingsTab==='data'?'secondary':'outline'} onClick={()=>setSettingsTab('data')}>Data &amp; Storage</Button>}
</div>{settingsTab==='data'&&allowed.includes('history')?<Panel><PersonalRecentlyDeleted rows={allRows} canRestore={canRestoreRow} onRestore={restoreRow} onOpen={openRow} onRefresh={()=>click(s.refresh)} refreshDisabled={s.refresh.disabled}/></Panel>:<Panel className="max-w-xl"><p className="text-[11px] tracking-[0.14em] text-subtle uppercase">Settings / appearance</p><h2 className="mt-1 mb-5 text-xl font-semibold">Appearance</h2><AppearanceControls theme={theme} setTheme={setTheme} appearance={preferences.appearance} setAppearance={appearance => updatePreferences({ appearance })}/>{preferenceNotice && <p role="status" className="mt-4 text-sm text-muted">{preferenceNotice}</p>}</Panel>}</div> : current === 'telemetry' || current === 'models' || current === 'system-memory' || current === 'logs' ? <div className="h-full overflow-y-auto"><PersonalSystem key={identity + current + s.scope} place={current} client={client} onError={onError} admitted={() => act(null, () => {})}/></div> : <p className="p-5 text-muted">No workspace functions are enabled for this account.</p>}</main></MainColumn></ShellCanvas>;
}
/** Progressive enhancement. The original controller keeps all authority and mutation ownership. */
export function mountSharedPresentation(page: Document, media: MatchMedia | undefined | null, client: PersonalClient, onError: (error: unknown, presentation?: 'imagine') => void, selectChat?: (id:string|null,kind?:'chat'|'imagine')=>void, synchronizeChat?:()=>Promise<void>, newChat?:()=>void): PhoneShell {
    if (!page.body || !page.defaultView || typeof page.querySelector !== 'function')
        return mountPhone(page, media);
    const legacy = page.querySelector('main')!, host = page.createElement('div');
    host.dataset.personalShared = '';
    host.hidden = true;
    page.body.append(host);
    const react = createRoot(host), listeners = new Set<() => void>();
    let context: VerifiedContext | null = null, unreachable = false, alive = true;
    const by = <T extends HTMLElement>(id: string) => page.getElementById(id) as T;
    const confirmed = () => alive && !by('content').hidden && !!context && !unreachable && by('content').dataset.access === 'verified';
    const fence = createPresentationFence(confirmed);
    const capture = (): Snapshot => { const admitted = confirmed(); return { scope: fence.current(), confirmed: admitted, entryChat: admitted ? by('content').dataset.entryChat : undefined, entryKind: admitted && by('content').dataset.entryKind==='imagine' ? 'imagine' : 'chat', context: admitted ? context : null, status: by('status').textContent ?? '', statusOwner:by('status').dataset.statusOwner, availability: by('reply-availability').textContent ?? '', rows: admitted ? Array.from(by('texts').children).map(node => { const el = node as HTMLElement, history = el.querySelector('.reply-history')!; return { id: el.querySelector<HTMLButtonElement>('.reply-send')!.dataset.replySend!, title: field(el).value || 'New chat', state:(el.dataset.state??'active') as Row['state'],pinned:el.dataset.pinned==='true',deletedAt:el.dataset.deletedAt?Number(el.dataset.deletedAt):undefined,purgeAfter:el.dataset.purgeAfter?Number(el.dataset.purgeAfter):undefined, unsaved: el.dataset.localDraft === 'true', updatedAt: Number(el.dataset.updatedAt)||0, node: el, draft: el.querySelector<HTMLTextAreaElement>('.reply-draft')!, send: el.querySelector<HTMLButtonElement>('.reply-send')!, stop: el.querySelector<HTMLButtonElement>('.reply-stop')!, thinking: el.querySelector<HTMLElement>('.reply-thinking')?.hidden === false, messages: Array.from(history.children).map(turn => ({ user: turn.classList.contains('user-turn'), text: turn.querySelector('.message-body')?.textContent ?? '', notes: Array.from(turn.querySelectorAll('[data-shared-knowledge],[data-reply-shortened]')).map(n => n.textContent ?? '') })) }; }) : [], projects: admitted ? Array.from(by('projects').children) as HTMLElement[] : [], create: by('create-text'), refresh: by('reload'), logout: by('logout'), projectSelect: by('project-select'), projectName: by('project-name'), projectCreate: by('create-project'), management: admitted ? by('users-management') : null }; };
    let snapshot = capture();
    let committedScope = -1;
    const sync = () => {
        if (!alive) return;
        snapshot = capture();
        if (!snapshot.confirmed) {
            context = null; fence.invalidate();
            if (!host.hidden) host.hidden = true;
            if (legacy.hidden) legacy.hidden = false;
        } else {
            if (committedScope !== snapshot.scope && !host.hidden) host.hidden = true;
            if (!legacy.hidden) legacy.hidden = true;
        }
        for (const fn of listeners) fn();
    };
    const store: PresentationStore = {
        get: () => snapshot, selectChat, synchronizeChat, newChat,
        subscribe: fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, sync,
        run: (at, node, action) => fence.run(at.scope, node, action),
        committed: at => {
            // Only this exact, still-admitted committed render may expose a new scope.
            if (at !== snapshot || !at.confirmed) return;
            fence.run(at.scope, null, () => { committedScope = at.scope; if (host.hidden) host.hidden = false; });
        }
    };
    react.render(<PersonalInterface store={store} client={client} onError={onError}/>);
    const observer = new page.defaultView.MutationObserver(records => {
        // A Send availability change can reuse the admitted row nodes. Mixed mutations
        // (history, status, ownership or visibility) always take a fresh snapshot.
        const sendOnly = records.every(record => record.type === 'attributes' &&
            record.attributeName === 'disabled' && record.target instanceof HTMLButtonElement &&
            record.target.matches('.reply-send'));
        if (alive && sendOnly && snapshot.confirmed && confirmed() && snapshot.scope === fence.current()) {
            snapshot = { ...snapshot };
            for (const listener of listeners) listener();
        } else {
            sync();
        }
    });
    observer.observe(legacy, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'disabled', 'data-access'] });
    return { get layout() { return 'phone' as const; }, setOverride() { }, setContext(next) { fence.invalidate(); host.hidden = true; const parsed = next ? parseContext(next, 'super') : null; context = parsed?.ok ? parsed.context : null; unreachable = false; /* main reveals content after this callback; do not clear that pending context. */ }, sync, setUnreachable(value) { unreachable = value; sync(); }, showPower() { }, navigate() { }, openDrawer() { }, closeDrawer() { }, destroy() { alive = false; fence.invalidate(); observer.disconnect(); react.unmount(); host.remove(); legacy.hidden = false; listeners.clear(); } };
}
