import { useSyncExternalStore, useState, useRef, useEffect, type MouseEvent } from 'react';
import { conversationDurability } from '../../lib/zeroos/conversationApi';
import { useZeroOS } from '../../lib/zeroos/store';
import type { AccessLevel } from '../../lib/zeroos/types';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { SaveState } from '../../lib/zeroos/conversationDurability';

function primaryNotice(state: SaveState) {
  if (state.status === 'saving') return 'Saving conversations…';
  if (state.status === 'loading') return state.recovery && !state.candidate
    ? 'Waiting to load the canonical conversation workspace. A previous recovery copy is retained separately.'
    : 'Waiting for the conversation workspace.';
  if (state.message) return state.message;
  if (state.status === 'saved' && state.recovery && !state.candidate) {
    return 'The canonical conversation workspace was loaded for this page. A previous recovery copy is retained separately.';
  }
  if (state.recovery) return 'A separate local recovery copy is available.';
  if (state.candidate) return 'Unsaved local conversation work is kept separately.';
  return null;
}

function loadBlocked(state: SaveState) {
  return state.pending > 0 || state.activeRequests > 0 || state.resolving
    || Boolean(state.candidate && state.recovery);
}

function needsOwnerNotice(state: SaveState) {
  return state.status === 'conflict' || state.status === 'error'
    || state.recovery !== null || state.rawRecovery !== null || state.recoveryReadFailed
    || state.restored || state.hydrationRequired || state.storageWarning;
}

export function SaveNotice({ state, onExport, onLoad, onDiscard }: {
  state: SaveState; onExport: () => void; onLoad: (event: MouseEvent<HTMLButtonElement>) => void; onDiscard: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  if (!needsOwnerNotice(state)) return state.refusal
    ? <p role="status" className="zero-chat-notice zero-chat-notice--warning border-b border-amber-500/40 bg-amber-500/10 p-3 text-sm">{state.refusal}</p>
    : null;
  const recoveryOnly = Boolean(state.recovery && !state.candidate);
  const canLoadServerVersion = (state.status === 'conflict' || state.status === 'error')
    && Boolean(state.candidate || state.recovery || state.rawRecovery !== null
      || state.recoveryReadFailed || state.hydrationRequired);
  const heading = state.restored && state.candidate && state.recovery && state.status === 'conflict'
    ? 'This browser has two local copies from a previous session.'
    : primaryNotice(state);
  return <div role="status" className="zero-chat-notice zero-chat-notice--warning border-b border-amber-500/40 bg-amber-500/10 p-3 text-sm">
    {heading && <p>{heading}</p>}
    {state.refusal ? <p>{state.refusal}</p> : null}
    {state.candidate && state.recovery && canLoadServerVersion && <p>
      Export both copies with “Export local copy”. Once you have checked the export, you can discard the older recovery copy to enable loading. Your new edits stay separate.
    </p>}
    {state.candidate && !state.restored && state.status === 'conflict' && <p>
      A change in another chat can also interrupt a save. Export your edits, load the server version, then reapply the edits you still want.
    </p>}
    {state.candidate && <p>Unsaved current local work is kept separately. Export it before discarding or closing this browser session. Unexpected browser closure may lose the candidate.</p>}
    {state.recovery && <p>A previous recovery copy is retained separately. It does not establish the current canonical transcript or revision.</p>}
    {state.restored && state.candidate && <p>Resolve the unsaved local candidate before starting or editing chats in this workspace.</p>}
    {state.restored && !state.candidate && !state.recovery && <p>Stored recovery data is unreadable and cannot be treated as a valid previous recovery copy.</p>}
    {state.hydrationRequired && <p>The canonical conversation workspace is not confirmed loaded. Editing and generation remain unavailable until canonical adoption succeeds.</p>}
    {recoveryOnly && !state.hydrationRequired && !state.restored && <p>The retained previous recovery copy does not restrict ordinary work in the canonical transcript loaded for this page.</p>}
    {state.rawRecovery !== null && <p>Untrusted raw recovery data is retained unchanged. It is not a usable transcript or revision. Export it before explicitly discarding it; editing and generation remain restricted until it is handled and canonical adoption succeeds.</p>}
    {state.activeRequests > 0 && canLoadServerVersion && <p>Wait for the outstanding chat response before loading the server version.</p>}
    {state.storageWarning && (state.candidate || state.recovery) && <p>The browser recovery store is unavailable. Export your copy now; memory alone cannot survive reload.</p>}
    {state.storageWarning && !state.candidate && !state.recovery && <p>The browser recovery store is unavailable or unreadable. No stored copy is treated as valid evidence of the current transcript.</p>}
    {(state.candidate || state.recovery || state.rawRecovery !== null) && <button className="zero-chat-inline-action mr-4 underline" onClick={onExport}>{state.rawRecovery !== null ? 'Export untrusted raw recovery' : 'Export local copy'}</button>}
    {canLoadServerVersion && <button className="zero-chat-inline-action mr-4 underline" disabled={loadBlocked(state)} onClick={onLoad}>Load server version…</button>}
    {(state.recovery || state.rawRecovery !== null) && <button className="zero-chat-inline-action underline" onClick={onDiscard}>Discard recovery copy…</button>}
  </div>;
}

export function OtherViewSaveNotice({ access, state, onOpen }: {
  access: AccessLevel; state: SaveState; onOpen: () => void;
}) {
  if (!needsOwnerNotice(state)) return null;
  if (state.candidate) {
    return <p role="alert" className="zero-chat-notice zero-chat-notice--warning border-b border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      Unsaved conversation work is retained in your {access} workspace view. <button className="zero-chat-inline-action underline" onClick={onOpen}>Open recovery controls</button>
    </p>;
  }
  if (state.rawRecovery !== null || state.recoveryReadFailed) {
    return <p role="alert" className="zero-chat-notice zero-chat-notice--warning border-b border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      Untrusted or unreadable recovery data is retained in your {access} workspace view. <button className="zero-chat-inline-action underline" onClick={onOpen}>Open recovery controls</button>
    </p>;
  }
  if (state.recovery) {
    return <p role="status" className="zero-chat-notice zero-chat-notice--warning border-b border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      A previous recovery copy is retained in your {access} workspace view. It does not restrict the current view. <button className="zero-chat-inline-action underline" onClick={onOpen}>Open recovery controls</button>
    </p>;
  }
  return null;
}

type RecoveryConfirmation = { kind: 'load' | 'discard'; access: AccessLevel; body: string;
  candidate: SaveState['candidate']; recovery: SaveState['recovery']; rawRecovery: string | null; invoker: HTMLButtonElement };

export function ConversationSaveNotice() {
  const access = useZeroOS(s => s.access);
  // A reply may become unsaved while another access is visible.
  const states = {
    user: useSyncExternalStore(conversationDurability.subscribe, () => conversationDurability.get('user')),
    advanced: useSyncExternalStore(conversationDurability.subscribe, () => conversationDurability.get('advanced')),
    admin: useSyncExternalStore(conversationDurability.subscribe, () => conversationDurability.get('admin')),
  };
  const state = states[access];
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<RecoveryConfirmation | null>(null);
  const confirmationRef = useRef<RecoveryConfirmation | null>(null);
  function dismissConfirmation() { confirmationRef.current = null; setConfirmation(null); }
  useEffect(() => () => { confirmationRef.current = null; }, []);
  function sameRecovery(intent: RecoveryConfirmation) {
    const now = conversationDurability.get(intent.access);
    return intent.access === useZeroOS.getState().access && now.candidate === intent.candidate
      && now.recovery === intent.recovery && now.rawRecovery === intent.rawRecovery;
  }
  useEffect(() => {
    if (confirmation && (confirmation.access !== access || !sameRecovery(confirmation))) dismissConfirmation();
  }, [access, state, confirmation]);
  function openConfirmation(kind: RecoveryConfirmation['kind'], body: string, invoker: HTMLButtonElement) {
    const intent = { kind, body, access, candidate: state.candidate, recovery: state.recovery, rawRecovery: state.rawRecovery, invoker };
    confirmationRef.current = intent; setConfirmation(intent);
  }
  function confirmOperation() {
    const intent = confirmationRef.current;
    dismissConfirmation();
    if (!intent || !sameRecovery(intent)) return;
    const now = conversationDurability.get(intent.access);
    if (intent.kind === 'discard') conversationDurability.discardRecovery(intent.access);
    else if (!loadBlocked(now)) void loadServerVersion(intent.access);
  }
  const onExport = () => {
    const blob = new Blob([conversationDurability.export(access)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = `zeroos-${access}-recovery.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const onLoad = (event: MouseEvent<HTMLButtonElement>) => {
    if (loadBlocked(state)) return;
    const detail = state.candidate
      ? 'Your unsaved local candidate will remain as a separate recovery copy. Reapply any changes you want to keep after loading.'
      : state.recovery
        ? 'The retained previous recovery copy will remain separate.'
        : 'Unreadable recovery data cannot establish the current transcript.';
    openConfirmation('load', `Load the current server version? ${detail} Export available local work first for a durable copy.`, event.currentTarget);
  };
  const loadServerVersion = async (capturedAccess: AccessLevel) => {
    try {
      await useZeroOS.getState().resolveConversations(capturedAccess);
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the server version.'); }
  };
  return <>{(['user', 'advanced', 'admin'] as const).filter(a => a !== access).map(a =>
    <OtherViewSaveNotice key={a} access={a} state={states[a]} onOpen={() => useZeroOS.getState().setAccess(a)} />,
  )}<SaveNotice state={state} onExport={onExport} onLoad={onLoad} onDiscard={event => openConfirmation('discard', 'Permanently discard this separate recovery copy? Export it first if you need to keep it.', event.currentTarget)} />{error && <p role="alert" className="zero-chat-notice zero-chat-notice--warning">{error}</p>}
      {confirmation ? <Dialog open onOpenChange={open => { if (!open) dismissConfirmation(); }}>
        <DialogContent className="zero-workspace zero-workspace-dialog [overflow-wrap:anywhere]" onCloseAutoFocus={event => {
          event.preventDefault();
          if (confirmation.invoker.isConnected) confirmation.invoker.focus({ preventScroll: true });
        }}>
          <DialogTitle>{confirmation.kind === 'discard' ? 'Permanently discard recovery copy?' : 'Load current server version?'}</DialogTitle>
          <DialogDescription>{confirmation.body}</DialogDescription>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" className="h-auto min-h-11 whitespace-normal py-2" onClick={dismissConfirmation}>Cancel</Button>
            <Button type="button" variant={confirmation.kind === 'discard' ? 'destructive' : 'default'} className="h-auto min-h-11 whitespace-normal py-2" disabled={confirmation.kind === 'load' && loadBlocked(state)} onClick={confirmOperation}>{confirmation.kind === 'discard' ? 'Discard recovery copy' : 'Load server version'}</Button>
          </div>
        </DialogContent>
      </Dialog> : null}
    </>;
}
