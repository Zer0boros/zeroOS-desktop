import { useZeroOS } from '@/lib/zeroos/store';
import { studioContentAllowed, studioContentIdentity } from '@/lib/zeroos/studioAccess';

/** Return to the existing selection. New Chat must always open a blank composer. */
export function ChatSetupReturn() {
  const target = useZeroOS(s => s.chatSetupReturn);
  const current = useZeroOS(s => s.nav === 'models' && target !== undefined &&
    target.access === s.access && target.id === s.currentId);
  if (!current || !target || target.identity !== studioContentIdentity()) return null;
  function goBack() {
    const state = useZeroOS.getState();
    if (!target || state.chatSetupReturn !== target || state.nav !== 'models' ||
        target.identity !== studioContentIdentity() || !studioContentAllowed() ||
        target.access !== state.access || target.id !== state.currentId) return;
    state.setNav('chat');
  }
  return <div className="shrink-0 px-5 pt-3 text-sm">
    <button type="button" className="zero-action-row font-medium text-accent hover:underline" onClick={goBack}>Back to Chat</button>
  </div>;
}
