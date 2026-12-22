import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChatRowFrame, ChatRowOpen, ChatRenameInput, ChatDeleteDescription, ChatActionsButton, ChatActionGroup } from '../../src/components/zeroos/presentation/Shell';
import { Button } from '../../src/components/ui/button';

/** Move focus within the rendered menu; native Enter still activates its button. */
export function navigateConversationMenu(event: React.KeyboardEvent<HTMLDivElement>) {
  const key = event.key;
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'));
  if (!items.length) return;
  const at = items.findIndex(item => item === event.currentTarget.ownerDocument.activeElement);
  let next = 0;
  if (key === 'End' || key === 'ArrowUp' && at <= 0) next = items.length - 1;else if (key === 'ArrowUp') next = at - 1;else if (key === 'ArrowDown') next = (at + 1) % items.length;
  event.preventDefault();
  event.stopPropagation();
  items[next].focus();
}
export type ConversationCommand = {
  key: string;
  label: string;
  disabled: boolean;
  run: () => void;
};
/** Same sidebar interactions for text and Imagine; each caller owns and fences its actions. */
export function ConversationRow({
  row,
  active,
  onOpen,
  onRename,
  commands,
  admitted
}: {
  row: {
    id: string;
    title: string;
  };
  active: boolean;
  onOpen: () => void;
  onRename?: (title: string) => void;
  commands: ConversationCommand[];
  admitted: () => boolean;
}) {
  const [deleting, setDeleting] = useState(false);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    maxHeight: number;
  } | null>(null);
  const [open, setOpen] = useState(false),
    [renaming, setRenaming] = useState(false),
    [value, setValue] = useState(row.title);
  const confirmation = useRef<HTMLDivElement | null>(null),
    trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null),
    container = useRef<HTMLDivElement | null>(null);
  const hold = useRef<{
    timer?: ReturnType<typeof setTimeout>;
    x: number;
    y: number;
    fired: boolean;
  }>({
    x: 0,
    y: 0,
    fired: false
  });
  const available = !!onRename || commands.some(command => !command.disabled);
  const act = (work: () => void) => {
    if (!admitted()) return false;
    work();
    return true;
  };
  const portal = (content: ReactNode) => {
    const root = document.querySelector('[data-personal-shared]');
    return root ? createPortal(content, root) : null;
  };
  const cancelHold = () => {
    if (hold.current.timer !== undefined) clearTimeout(hold.current.timer);
    hold.current.timer = undefined;
  };
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useEffect(() => {
    setValue(row.title);
  }, [row.title]);
  useEffect(() => {
    document.addEventListener('scroll', cancelHold, true);
    return () => {
      cancelHold();
      document.removeEventListener('scroll', cancelHold, true);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target) && !menu.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  useLayoutEffect(() => {
    if (open && position) menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({
      preventScroll: true
    });
  }, [open, position]);
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const anchor = trigger.current?.getBoundingClientRect(),
      panel = menu.current;
    if (!anchor || !panel) return;
    const height = Math.min(panel.scrollHeight, window.innerHeight - 16),
      width = Math.min(224, window.innerWidth - 16);
    setPosition({
      left: Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(anchor.bottom + 8 + height <= window.innerHeight - 8 ? anchor.bottom + 8 : anchor.top - height - 8, window.innerHeight - height - 8)),
      maxHeight: window.innerHeight - 16
    });
    const close = () => setOpen(false);
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node) || !panel.contains(event.target)) close();
    };
    window.addEventListener('resize', close);
    document.addEventListener('scroll', scroll, true);
    return () => {
      window.removeEventListener('resize', close);
      document.removeEventListener('scroll', scroll, true);
    };
  }, [open]);
  useEffect(() => {
    if (!deleting) return;
    const dialog = confirmation.current;
    dialog?.querySelector<HTMLButtonElement>('button')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        setDeleting(false);
        trigger.current?.focus();
      }
      if (event.key === 'Tab') {
        const buttons = Array.from(dialog?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
        const first = buttons[0],
          last = buttons.at(-1);
        event.stopPropagation();
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [deleting]);
  const commit = () => {
    const next = value.trim();
    if (next && next !== row.title && onRename) act(() => onRename(next));
    else setValue(row.title);
    setRenaming(false);
  };
  return <div
    ref={container}
    onPointerDown={event => {
    hold.current.fired = false;
    if ((event.target as Element).closest('[role=menu],[role=alertdialog]')) return;
    if (!['touch', 'pen'].includes(event.pointerType) || event.button !== 0 || !available) return;
    cancelHold();
    hold.current = {
      x: event.clientX,
      y: event.clientY,
      fired: false,
      timer: setTimeout(() => {
        hold.current.timer = undefined;
        act(() => {
          hold.current.fired = true;
          setOpen(true);
        });
      }, 500)
    };
  }}
    onPointerMove={event => {
    if (Math.hypot(event.clientX - hold.current.x, event.clientY - hold.current.y) > 8) cancelHold();
  }}
    onPointerUp={cancelHold}
    onPointerCancel={() => {
    cancelHold();
    hold.current.fired = false;
  }}
    onContextMenu={event => {
    if (hold.current.fired) event.preventDefault();
  }}
    onClickCapture={event => {
    if (hold.current.fired) {
      hold.current.fired = false;
      event.preventDefault();
      event.stopPropagation();
    }
  }}
  >
  <ChatRowFrame active={active}>
   {renaming ? <ChatRenameInput
     value={value}
     maxLength={200}
     onChange={event => setValue(event.target.value)}
     onBlur={commit}
     onKeyDown={event => {
        if (event.key === 'Enter') commit();
        if (event.key === 'Escape') {
          setValue(row.title);
          setRenaming(false);
        }
      }}
   /> : <ChatRowOpen
        title={row.title}
        onClick={() => {
        setOpen(false);
        onOpen();
      }}
      />}
   <ChatActionGroup open={open || renaming}>
    <ChatActionsButton
      ref={trigger}
      aria-expanded={open}
      aria-haspopup="menu"
      disabled={!available}
      onClick={() => setOpen(!open)}
    />
   </ChatActionGroup>
  </ChatRowFrame>
  {open && portal(<div
    ref={menu}
    role="menu"
    aria-label="Conversation actions"
    style={position ?? {
      visibility: 'hidden'
    }}
    className="zero-menu fixed z-[70] w-56 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-border bg-elevated p-1 shadow-soft"
    onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else navigateConversationMenu(event);
    }}
  >
   {onRename && <button
     role="menuitem"
     type="button"
     className="zero-action-row flex min-h-11 w-full items-center rounded-sm px-2.5 py-2 text-left text-sm text-fg"
     onClick={() => {
        setValue(row.title);
        setOpen(false);
        setRenaming(true);
      }}
   >Rename conversation</button>}
   {commands.map(command => <button
     key={command.key}
     role="menuitem"
     type="button"
     disabled={command.disabled}
     className="zero-action-row flex min-h-11 w-full items-center rounded-sm px-2.5 py-2 text-left text-sm text-fg"
     onClick={() => {
        setOpen(false);
        if (command.key === 'delete') setDeleting(true);else act(command.run);
      }}
   >
    {command.label}
   </button>)}
  </div>)}
  {deleting && portal(<>
   <div className="fixed inset-0 z-[70] bg-bg/70" />
   <div
     ref={confirmation}
     role="alertdialog"
     aria-modal="true"
     aria-label="Confirm chat deletion"
     className="zero-dialog fixed top-1/2 left-1/2 z-[71] max-h-[90dvh] w-[min(92vw,400px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border bg-elevated p-6 shadow-soft"
     onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setDeleting(false);
          trigger.current?.focus();
        }
      }}
   >
    <h2 className="text-lg font-medium">Move chat to Recently Deleted?</h2>
    <p className="mt-3 text-sm text-muted"><ChatDeleteDescription title={row.title} /></p>
    <div className="mt-6 flex flex-wrap justify-end gap-2">
     <Button
       autoFocus
       variant="outline"
       size="sm"
       onClick={() => {
            setDeleting(false);
            trigger.current?.focus();
          }}
     >Cancel</Button>
     <Button
       size="sm"
       className="bg-[#e24c4a] text-white"
       onClick={() => {
            const command = commands.find(command => command.key === 'delete');
            if (command) act(command.run);
            setDeleting(false);
          }}
     >Delete</Button>
    </div>
   </div>
  </>)}
 </div>;
}
