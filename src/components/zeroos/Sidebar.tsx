import { recentFirst } from '../../lib/zeroos/chatListPresentation';
"use client";
import {NavButton,CollapseHead,SidebarFrame,SidebarIdentity,NewChatButton,SidebarList,SidebarFooter,ChatRowFrame,ChatRowOpen,ChatRenameInput,ChatDeleteDescription, ChatActionsButton,ChatActionGroup} from './presentation/Shell';

import { useMemo, useState, useSyncExternalStore } from "react";
import {
  ImageIcon,
  MessageSquare,
  Search,
  Settings2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { conversationHasContent, useZeroOS } from "@/lib/zeroos/store";
import { conversationEffectivelyActive } from "@/lib/zeroos/conversationLifecycle";
import { conversationInExperience } from "../../../shared/contracts/conversationExperience";
import { chatRequestView } from "@/lib/zeroos/chatRequest";
import { ADMIN_NAV, ADVANCED_SYSTEM, ADVANCED_WORKSPACE, USER_WORKSPACE, presentationAccess } from "@/lib/zeroos/nav";
import type { AccessLevel, Conversation, NavId } from "@/lib/zeroos/types";
import { SelectionLens } from "./primitives";
import { RoleSwitcher } from "./RoleSwitcher";
import { RecentActivityMarker, recentRequestActivity } from "./RecentActivityMarker";
import { chatListRows, showsEveryChatSet, type MacChatRow } from "@/lib/zeroos/macChatList";

const SYSTEM_TAB_NAV: NavId[] = ["system", "overview", "diagnostics", "storage", "backup"];
const WS_KEY = "zeroos-nav-workspace-open";
const SYS_KEY = "zeroos-nav-system-open";
/** Fix B5 (the Owner t1094u/t1095u): on this Mac the local admin has one chat list of his own. New chat,
 *  Imagine, Library and Memory always use his normal (user) set, whichever set the open chat came
 *  from; Recents and Search chats still reach every local set. Off the Mac seat there is only the
 *  open set, as before. No data moves. */
export const OWN_CHAT_SET: AccessLevel = "user";
const OWN_SET_NAV: ReadonlySet<NavId> = new Set<NavId>(["imagine", "files", "memory"]);

function readFlag(key: string, fallback: boolean) {
  if (typeof window === "undefined") return fallback;
  const value = window.localStorage.getItem(key);
  if (value === "0") return false;
  if (value === "1") return true;
  return fallback;
}

function PushPin({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      <path
        fill="currentColor"
        d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2Z"
      />
    </svg>
  );
}

export function ChatRow({
  chat,
  active,
  showIcon,
  requestActive = false,
  onOpen,
  prepare,
}: {
  chat: Conversation;
  active: boolean;
  showIcon?: boolean;
  requestActive?: boolean;
  onOpen: () => void;
  /** Mac list: a row from another saved set switches to that set before any row action. */
  prepare?: () => void;
}) {
  const pinStore = useZeroOS((s) => s.pinConversation);
  const renameStore = useZeroOS((s) => s.renameConversation);
  const deleteStore = useZeroOS((s) => s.deleteConversation);
  const pinConversation: typeof pinStore = (...args) => { prepare?.(); return pinStore(...args); };
  const renameConversation: typeof renameStore = (...args) => { prepare?.(); return renameStore(...args); };
  const deleteConversation: typeof deleteStore = (...args) => { prepare?.(); return deleteStore(...args); };
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [draft, setDraft] = useState(chat.title);

  function commitRename() {
    const next = draft.trim();
    if (next) renameConversation(chat.id, next);
    else setDraft(chat.title);
    setRenaming(false);
  }

  const showActions = menuOpen || renaming;

  return (
    <ChatRowFrame active={active} draggable={!renaming} onDragStart={(event)=>{event.dataTransfer.effectAllowed="move";event.dataTransfer.setData("application/x-zeroos-conversation",chat.id);}}>
      {showIcon ? <MessageSquare className="mr-2 size-3.5 shrink-0 opacity-70" /> : null}
      {renaming ? (
        <ChatRenameInput
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") {
              setDraft(chat.title);
              setRenaming(false);
            }
          }}
        />
      ) : (
        <ChatRowOpen title={chat.title} onClick={onOpen}/>
      )}
      <RecentActivityMarker active={requestActive} />
      <ChatActionGroup open={showActions}>
        <button
          type="button"
          aria-label={chat.pinned ? "Unpin conversation" : "Pin conversation"}
          className="zero-row-action zero-action-row flex size-7 items-center justify-center rounded-md text-subtle"
          onClick={(e) => {
            e.stopPropagation();
            pinConversation(chat.id);
          }}
        >
          <PushPin className="size-4" />
        </button>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <ChatActionsButton onClick={e => e.stopPropagation()}/>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="bottom" align="end" className="min-w-44" collisionPadding={12}>
            <DropdownMenuItem
              onSelect={() => {
                setDraft(chat.title);
                setRenaming(true);
              }}
            >
              Rename conversation
            </DropdownMenuItem>
            {!chat.projectId ? <DropdownMenuItem className="text-fail" onSelect={() => setConfirmDelete(true)}>
              Delete conversation
            </DropdownMenuItem> : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </ChatActionGroup>
      {confirmDelete ? (
        <Dialog open onOpenChange={setConfirmDelete}>
          <DialogContent className="w-[min(92vw,400px)] rounded-2xl border-border bg-elevated p-6 shadow-soft [&>button]:hidden">
            <DialogTitle className="text-lg font-medium">Move chat to Recently Deleted?</DialogTitle>
            <DialogDescription className="mt-3 text-sm text-muted">
              <ChatDeleteDescription title={chat.title}/>
            </DialogDescription>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full px-4"
                onClick={() => setConfirmDelete(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                className="rounded-full bg-[#e24c4a] px-4 text-white hover:bg-[#e24c4a] hover:opacity-90"
                onClick={() => {
                  deleteConversation(chat.id);
                  setConfirmDelete(false);
                }}
              >
                Delete
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </ChatRowFrame>
  );
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const nav = useZeroOS((s) => s.nav);
  const setNav = useZeroOS((s) => s.setNav);
  const newConversation = useZeroOS((s) => s.newConversation);
  const conversations = useZeroOS((s) => s.conversations);
  const workspaces = useZeroOS((s) => s.workspaces);
  const localSeat = useZeroOS((s) => s.localSeat);
  const projects = useZeroOS((s) => s.projects);
  const currentId = useZeroOS((s) => s.currentId);
  const selectConversation = useZeroOS((s) => s.selectConversation);
  const access = useZeroOS((s) => s.access);
  const level = useZeroOS((s) => presentationAccess(s.access, s.localSeat));
  const request = useSyncExternalStore(chatRequestView.subscribe, chatRequestView.get, chatRequestView.get);

  const [workspaceOpen, setWorkspaceOpen] = useState(() => readFlag(WS_KEY, true));
  const [systemOpen, setSystemOpen] = useState(() => readFlag(SYS_KEY, true));

  // Fix B2 (the Owner t1060u): Memory opens its own full page for every access level, like
  // Library and Projects; the S27 right-side drawer for the User set is gone.
  const go = (id: NavId) => {
    if (OWN_SET_NAV.has(id)) switchToOwnSet();
    setNav(id);
    onNavigate?.();
  };

  const workspace = level === "user" ? USER_WORKSPACE : ADVANCED_WORKSPACE;
  const showSystem = level === "advanced" || level === "admin";

  const systemItems = useMemo(() => {
    if (level === "admin") {
      const extra = ADMIN_NAV.filter((item) => !ADVANCED_SYSTEM.some((s) => s.id === item.id));
      return [...ADVANCED_SYSTEM, ...extra];
    }
    return ADVANCED_SYSTEM;
  }, [level]);

  // On the Mac seat this is every saved set (macChatList.ts); elsewhere only the open set.
  const rows = useMemo(
    () => chatListRows({ access, localSeat, conversations, workspaces })
      .filter(({ chat: c }) => conversationInExperience(c, "zeroos") && conversationHasContent(c) && conversationEffectivelyActive(c, projects))
      .sort((a, b) => recentFirst(a.chat, b.chat)),
    [access, localSeat, conversations, workspaces, projects],
  );
  const pinned = useMemo(() => rows.filter((row) => row.chat.pinned), [rows]);
  const recents = useMemo(() => rows.filter((row) => !row.chat.pinned), [rows]);

  function toggleWorkspace() {
    setWorkspaceOpen((prev) => {
      const next = !prev;
      window.localStorage.setItem(WS_KEY, next ? "1" : "0");
      return next;
    });
  }

  function toggleSystem() {
    setSystemOpen((prev) => {
      const next = !prev;
      window.localStorage.setItem(SYS_KEY, next ? "1" : "0");
      return next;
    });
  }

  function openSet(set: MacChatRow["set"]) {
    if (useZeroOS.getState().access !== set) useZeroOS.getState().setAccess(set);
  }

  function switchToOwnSet() {
    if (showsEveryChatSet(useZeroOS.getState())) openSet(OWN_CHAT_SET);
  }

  function openChat(row: MacChatRow) {
    // A chat saved in another set opens that set first, then the chat, so it never vanishes.
    openSet(row.set);
    selectConversation(row.chat.id);
    onNavigate?.();
  }

  return (
    <SidebarFrame>
      <SidebarIdentity onClose={onNavigate}/>
      <NewChatButton onClick={()=>{switchToOwnSet();newConversation();onNavigate?.();}}/>
      <SidebarList navigation={<>
        <div className="shrink-0 px-2">
          <NavButton active={nav === "imagine"} onClick={() => go("imagine")}>
            <ImageIcon className="size-4" /> Imagine
          </NavButton>
          <NavButton active={nav === "history"} onClick={() => go("history")}>
            <Search className="size-4" />
            Search chats
          </NavButton>
        </div>
        {/* Fix B5 (the Owner t1082u): no Local workspace heading or Local Chat item. Recents lists the chats
            of every local set on this Mac and opening one switches to its set; Chat stays in the set
            of the chat that is open; New chat, Imagine, Library and Memory use the user set
            (OWN_CHAT_SET, the Owner t1094u/t1095u). Nothing is moved or migrated. */}
        <div className="px-2">
          <CollapseHead label="Workspace" open={workspaceOpen} onToggle={toggleWorkspace} />
          {workspaceOpen
            ? workspace.map((item) => {
                const Icon = item.icon;
                return (
                  <NavButton
                    key={item.id}
                    active={nav === item.id}
                    onClick={() => go(item.id)}
                  >
                    <Icon className="size-4" />
                    {item.label}
                  </NavButton>
                );
              })
            : null}
        </div>

        {showSystem ? (
          <div className="px-2">
            <CollapseHead label="System" open={systemOpen} onToggle={toggleSystem} />
            {systemOpen ? (
              <>
                {systemItems.map((item) => {
                  const Icon = item.icon;
                  const active = item.id === "system" ? SYSTEM_TAB_NAV.includes(nav) : nav === item.id;
                  return (
                    <NavButton key={item.id} active={active} onClick={() => go(item.id)}>
                      <Icon className="size-4" />
                      {item.label}
                    </NavButton>
                  );
                })}
              </>
            ) : null}
          </div>
        ) : null}
      </>}>
        <div className="px-2 pt-2 pb-3">
          {pinned.length > 0 ? (
            <div className="min-w-0 pb-1">
              <p className="px-3 pt-2 pb-1.5 text-[10px] font-medium tracking-[0.16em] text-subtle uppercase">
                Pinned
              </p>
              {pinned.map((row) => (
                <ChatRow
                  key={`${row.set}:${row.chat.id}`}
                  chat={row.chat}
                  showIcon
                  active={row.set === access && row.chat.id === currentId && nav === "chat"}
                  onOpen={() => openChat(row)}
                  prepare={() => openSet(row.set)}
                />
              ))}
            </div>
          ) : null}
          <p className="px-3 pt-2 pb-1.5 text-[10px] font-medium tracking-[0.16em] text-subtle uppercase">
            Recents
          </p>
          {recents.map((row) => (
            <ChatRow
              key={`${row.set}:${row.chat.id}`}
              chat={row.chat}
              active={row.set === access && row.chat.id === currentId && nav === "chat"}
              requestActive={recentRequestActivity(chatRequestView.forConversation?.(row.set, row.chat.id) ?? request, row.set, row.chat.id)}
              onOpen={() => openChat(row)}
              prepare={() => openSet(row.set)}
            />
          ))}
        </div>
      </SidebarList>

      <SidebarFooter>
        <div className="zero-lens-scope zero-sidebar-lens-scope zero-sidebar-footer-selection">
        <SelectionLens selector=".zero-selected" />
        <NavButton active={nav === "settings"} onClick={() => go("settings")}>
          <Settings2 className="size-4" />
          Settings
        </NavButton>
        </div>
        <div className="zero-profile mt-2 min-w-0">
          <RoleSwitcher compact />
        </div>
      </SidebarFooter>
    </SidebarFrame>
  );
}
