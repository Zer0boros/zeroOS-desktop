import { useEffect, useRef } from 'react';
import type { NavigationController, NavigationState } from '../state/presentation';
export function ProjectReviewDialog({ controller, state }: { controller: NavigationController; state: NavigationState }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const review = state.review;
  useEffect(() => { if (review && !dialog.current?.open) dialog.current?.showModal(); }, [review]);
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(controller.expireReview, Math.max(0, review.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [controller, review]);
  if (!review) return null;
  return <dialog ref={dialog} className="zer0-project-review" aria-labelledby="zer0-project-review-title" onCancel={event => { event.preventDefault(); controller.dismissReview(); }}>
    <h2 id="zer0-project-review-title">Open Project</h2><p>Review the selected folder. Registration does not grant permissions or submit a task.</p>
    <dl><dt>Project</dt><dd>{review.label}</dd><dt>Canonical path</dt><dd>{review.canonicalPath}</dd></dl>
    {review.suggestedScopes.length > 0 && <p>Suggested scopes (not granted): {review.suggestedScopes.map(scope => scope.path).join(', ')}</p>}
    {state.reviewExpired && <p role="alert">This folder review expired. Open Project… to review it again.</p>}
    {state.actionError && <p role="alert">{state.actionError.message} {state.actionError.code === 'OFFLINE' && 'Publication outcome not confirmed. Refresh Projects or retry this same review while it remains valid.'}</p>}
    <div><button type="button" onClick={controller.dismissReview} disabled={state.actionBusy}>Cancel</button>
      <button type="button" className="zer0-principal" disabled={state.actionBusy || state.reviewExpired || state.connection.status !== 'online'} onClick={() => void controller.confirmWorkspace()}>
        {state.actionBusy ? 'Confirming…' : review.existingWorkspaceId ? 'Select existing Project' : 'Register and select Project'}
      </button></div>
  </dialog>;
}
