import { useEffect, useRef, useState } from 'react';
import type { ChatTerminalPresentation } from '@/lib/zeroos/chatRequest';
import type { ChatRequestOrigin } from '@/lib/zeroos/chatRequestOwnership';

type CompletionProps = {
  terminal: ChatTerminalPresentation | null;
  access: ChatRequestOrigin['access'];
  conversationId: string;
  activeOrigin: ChatRequestOrigin | null;
  admittedOrigin?: ChatRequestOrigin | null;
};

/** Presentation only: the owner supplies terminal truth; the timer only bounds its display. */
export function useChatCompletion({ terminal, access, conversationId, activeOrigin, admittedOrigin = null }: CompletionProps) {
  const observed = useRef({ sequence: terminal?.sequence, access, conversationId, admittedOrigin });
  const [completion, setCompletion] = useState<ChatTerminalPresentation | null>(null);
  useEffect(() => {
    const previous = observed.current;
    const changedIdentity = previous.access !== access || previous.conversationId !== conversationId;
    const isNew = terminal !== null && previous.sequence !== terminal.sequence;
    // An accepted first send can create its conversation and complete between renders.
    // Only the newly supplied exact admission object authorizes that blank→created transition.
    const acceptedFirstSend = previous.conversationId === '' && previous.access === access
      && admittedOrigin !== null && admittedOrigin !== previous.admittedOrigin && terminal?.origin === admittedOrigin;
    observed.current = { sequence: terminal?.sequence, access, conversationId, admittedOrigin };
    if (changedIdentity || activeOrigin || isNew) setCompletion(null);
    if ((!changedIdentity || acceptedFirstSend) && !activeOrigin && isNew && terminal.status === 'completed'
      && terminal.origin.access === access && terminal.origin.conversationId === conversationId) setCompletion(terminal);
  }, [terminal, access, conversationId, activeOrigin, admittedOrigin]);
  useEffect(() => {
    if (!completion) return;
    const timer = setTimeout(() => setCompletion(null), 360);
    return () => clearTimeout(timer);
  }, [completion]);
  // Prevent a stale glyph in the render before effects consume navigation/new-request changes.
  return !activeOrigin && completion?.origin.access === access && completion.origin.conversationId === conversationId
    ? completion : null;
}
