import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../../../lib/utils';
/** Actual zeroOS Chat surfaces, with all state and effects left with each caller. */
export function ChatPaneFrame({ children }: {
    children: ReactNode;
}) { return <div className="zero-chat-pane flex h-full min-h-0 flex-col">{children}</div>; }
export function ChatLayout({ empty, children }: {
    empty: boolean;
    children: ReactNode;
}) { return <div className="zero-chat-layout" data-empty={empty}>{children}</div>; }
export function ChatContent({ children }: {
    children: ReactNode;
}) { return <div className="zero-chat-content flex min-h-0 flex-col">{children}</div>; }
export function ChatEmpty({ children }: {
    children: ReactNode;
}) { return <div className="zero-chat-empty flex min-h-0 flex-1 items-center justify-center"><h1 className="text-center text-fg">{children}</h1></div>; }
export function ChatTranscript({ children }: {
    children: ReactNode;
}) { return <div className="zero-chat-transcript mx-auto min-w-0">{children}</div>; }
export function ChatMessageFrame({ user, children }: {
    user: boolean;
    children: ReactNode;
}) { return <article className={cn('zero-chat-message flex flex-col gap-2', user ? 'items-end' : 'items-start')}>{children}</article>; }
export function ChatMessageBody({ user, error, children }: {
    user: boolean;
    error?: boolean;
    children: ReactNode;
}) { return <div className={cn('min-w-0 break-words text-sm leading-relaxed text-fg', user ? 'zero-chat-user-message' : 'zero-chat-assistant-message', error && 'text-fail')}>{children}</div>; }
export function ComposerSlot({ children, ...props }: ComponentProps<'div'>) { return <div {...props} className="zero-chat-composer-slot">{children}</div>; }
export function ComposerFrame({ working, children }: {
    working: boolean;
    children: ReactNode;
}) { return <div className="zero-chat-composer-wrap mx-auto w-full min-w-0 max-w-3xl px-3 pb-3 sm:px-4 sm:pb-6"><div className="zero-chat-composer" data-working={working}><div className="zero-chat-composer-shell" aria-hidden={true}/><svg className="zero-chat-perimeter" aria-hidden={true} focusable="false"><rect className="zero-chat-light" pathLength={1000}/></svg>{children}</div></div>; }
export function ComposerBody({ children }: {
    children: ReactNode;
}) { return <div className="zero-chat-composer-body flex max-h-[min(42vh,22rem)] flex-col overflow-hidden">{children}</div>; }
export const CHAT_INPUT_CLASS = 'zero-chat-input block min-h-9 min-w-0 resize-none border-0 bg-transparent px-1.5 py-2 text-sm leading-5 break-words';
