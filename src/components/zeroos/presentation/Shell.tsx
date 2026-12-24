import type { ComponentProps, ReactNode } from 'react';
import { ChevronDown, ChevronRight, Menu, MoreHorizontal, Plus, X } from 'lucide-react';
import { Button } from '../../ui/button';
import { cn } from '../../../lib/utils';
import { Mark } from '../Mark';
import { SelectionLens } from '../primitives';
/** Render-only current zeroOS presentation. No store, service, account selection or authority. */
export function ShellCanvas({ children }: {
    children: ReactNode;
}) { return <div className="zero-shell flex h-dvh max-h-dvh overflow-hidden bg-bg text-fg"><span className="zero-canvas-dark" aria-hidden="true"/><span className="zero-canvas-light" aria-hidden="true"/>{children}</div>; }
export function DesktopSidebar({ children, inert }: {
    children: ReactNode;
    inert?: boolean;
}) { return <aside className="hidden w-[272px] shrink-0 overflow-hidden border-r border-border lg:block" inert={inert}>{children}</aside>; }
export function MainColumn({ children, inert }: {
    children: ReactNode;
    inert?: boolean;
}) { return <div className="flex min-h-0 min-w-0 flex-1 flex-col" inert={inert} aria-busy={inert || undefined}>{children}</div>; }
export function TopBarFrame({ children, onMenu }: {
    children: ReactNode;
    onMenu: () => void;
}) { return <header className="zero-topbar flex min-h-14 shrink-0 items-center gap-2 border-b border-border px-2 sm:gap-3 sm:px-3 md:px-5"><Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={onMenu} aria-label="Open menu"><Menu className="size-4"/></Button>{children}</header>; }
export function NavButton({ active, disabled, onClick, children }: {
    active?: boolean;
    disabled?: boolean;
    onClick: () => void;
    children: ReactNode;
}) { return <button type="button" disabled={disabled} aria-current={active ? 'page' : undefined} onClick={onClick} className={cn('zero-nav-row zero-action-row flex min-h-10 w-full items-center gap-2.5 rounded-md px-3 py-2 text-[13px] transition-colors duration-200 lg:min-h-8 lg:py-1.5', active ? 'zero-selected bg-elevated text-fg shadow-[var(--shadow-border)]' : 'text-muted', disabled && 'opacity-40')}>{children}</button>; }
export function CollapseHead({ label, open, onToggle }: {
    label: string;
    open: boolean;
    onToggle: () => void;
}) { return <button type="button" onClick={onToggle} aria-expanded={open} className="zero-collapse zero-action-row flex min-h-10 w-full items-center justify-between px-3 py-2.5 text-[10px] lg:min-h-8 lg:py-2 font-medium tracking-[0.16em] text-subtle uppercase hover:text-muted">{label}{open ? <ChevronDown className="size-3.5"/> : <ChevronRight className="size-3.5"/>}</button>; }
export function SidebarFrame({ children }: {
    children: ReactNode;
}) { return <div className="zero-sidebar flex h-full min-h-0 flex-col overflow-hidden bg-surface">{children}</div>; }
export function SidebarIdentity({ onClose }: {
    onClose?: () => void;
}) { return <div className="zero-sidebar-identity flex shrink-0 items-center"><Mark variant="sidebar" className="shrink-0"/><div className="min-w-0"><p className="truncate text-sm font-semibold tracking-tight">zeroOS</p><p className="text-[11px] text-subtle">Private local AI</p></div>{onClose ? <button type="button" aria-label="Close menu" className="zero-action-row ml-auto flex size-11 shrink-0 items-center justify-center rounded-md text-muted" onClick={onClose}><X className="size-4"/></button> : null}</div>; }
export function NewChatButton({ onClick, disabled }: {
    onClick: () => void;
    disabled?: boolean;
}) { return <div className="shrink-0 px-3 pt-1 pb-3"><Button variant="outline" className="zero-new-chat w-full justify-start" size="sm" onClick={onClick} disabled={disabled}><Plus className="size-4"/>New chat</Button></div>; }
export function SidebarList({ navigation, children }: { navigation: ReactNode; children: ReactNode }) {
  return (
    <div data-sidebar-scroll="" className="zero-lens-scope zero-sidebar-lens-scope relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
      <SelectionLens selector=".zero-selected" priority="[data-lens-priority=true]"/>
      <div data-sidebar-section="navigation">{navigation}</div>
      <div data-sidebar-section="recents">{children}</div>
    </div>
  );
}
export function SidebarFooter({ children }: {
    children: ReactNode;
}) { return <div className="shrink-0 border-t border-border bg-surface p-3">{children}</div>; }
export function IdentityChip({ name, where }: {
    name: string;
    where: string;
}) { return <div className="min-w-0"><div data-identity-chip className="zero-identity zero-rail flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 text-left"><span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-panel text-[11px] font-semibold" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span><span className="min-w-0 flex-1"><span className="block truncate text-[11px] font-medium">{name}</span>{where && <span className="block truncate text-[10px] text-subtle">{where}</span>}</span></div></div>; }
export function ChatRowFrame({ active, children, ...props }: ComponentProps<'div'> & {
    active: boolean;
}) { return <div {...props} data-lens-priority={active || undefined} className={cn('zero-nav-row group flex min-h-10 w-full min-w-0 items-center overflow-hidden rounded-md px-2.5 transition-colors duration-200', active ? 'zero-selected bg-elevated text-fg shadow-[var(--shadow-border)]' : 'text-muted')}>{children}</div>; }
export function ChatRowOpen({ title, onClick }: {
    title: string;
    onClick: () => void;
}) { return <button type="button" onClick={onClick} title={title} className="zero-chat-open zero-action-row w-0 min-w-0 flex-1 self-stretch overflow-hidden text-left text-sm text-ellipsis whitespace-nowrap">{title}</button>; }

/** Host row affordances; state and allowed actions stay with each caller. */
export function ChatRenameInput(props: ComponentProps<'input'>) { return <input autoFocus aria-label="Conversation name" className="zero-field h-9 min-w-0 flex-1 rounded-sm bg-transparent px-0.5 text-sm text-fg outline-none" {...props}/>; }
export function ChatActionsButton(props: ComponentProps<'button'>) { return <button type="button" aria-label="Conversation actions" className="zero-row-action zero-action-row flex size-7 items-center justify-center rounded-md text-subtle" {...props}><MoreHorizontal className="size-4"/></button>; }
export function ChatActionGroup({open,children}: {open:boolean;children:ReactNode}) { return <div className={cn('ml-0.5 shrink-0 items-center',open?'flex':'flex lg:hidden lg:group-hover:flex lg:group-focus-within:flex')}>{children}</div>; }

export function ChatDeleteDescription({title}:{title:string}) {return <><span>This will move </span><span className="font-semibold break-words text-fg">{title}</span><span> to Recently Deleted. You can restore it before its 30-day recovery deadline.</span></>;}
