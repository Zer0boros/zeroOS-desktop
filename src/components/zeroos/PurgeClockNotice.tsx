import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

type Status = { confirmationRequired: boolean; fault: string | null; eligibilityTime?: number | null; maintenanceFault?: string | null };
type Review = { token: string; observedAt: number; lifetimeMs: number; warning: string };
type Offer = Review & { expiresAt: number };
async function request<T>(suffix = '', body?: unknown): Promise<T> {
  const response = await fetch(`http://127.0.0.1:8787/lifecycle/purge-clock${suffix}`, body === undefined
    ? { credentials: 'include', cache: 'no-store' }
    : { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const payload = await response.json();
  if (!response.ok || !payload.ok) throw new Error(payload.error?.message ?? 'Clock confirmation is unavailable.');
  return payload.data as T;
}
/** Browser timing only retires an offer; the Supervisor remains the sole expiry authority. */
export function PurgeClockNotice() {
  const [status, setStatus] = useState<Status>();
  const [review, setReview] = useState<Offer>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'review' | 'confirm' | null>(null);
  const [loading, setLoading] = useState(true);
  const [remaining, setRemaining] = useState(0);
  const alive = useRef(false), action = useRef(false), epoch = useRef(0), statusEpoch = useRef(0);
  const offer = useRef<Offer | undefined>(undefined);
  const refresh = useCallback(async () => {
    const version = ++statusEpoch.current;
    setLoading(true);
    try {
      const next = await request<Status>();
      if (alive.current && version === statusEpoch.current) setStatus(next);
    } catch {
      if (alive.current && version === statusEpoch.current) {
        setStatus(undefined);
        setError('Unable to verify clock status. Check the local Supervisor and refresh status.');
      }
    } finally { if (alive.current && version === statusEpoch.current) setLoading(false); }
  }, []);
  useEffect(() => {
    alive.current = true;
    void refresh();
    const returned = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      // Returning after sleep or another tab requires a fresh visible review.
      if (!action.current) { offer.current = undefined; setReview(undefined); setOpen(false); void refresh(); }
    };
    window.addEventListener('focus', returned);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', returned);
    const poll = setInterval(() => {
      if (!action.current && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) void refresh();
    }, 5000);
    return () => {
      alive.current = false; epoch.current++; statusEpoch.current++; offer.current = undefined;
      window.removeEventListener('focus', returned);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', returned);
      clearInterval(poll);
    };
  }, [refresh]);
  useEffect(() => {
    if (!review) return;
    const tick = () => setRemaining(Math.max(0, Math.ceil((review.expiresAt - performance.now()) / 1000)));
    tick(); const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [review]);

  function cancel() {
    if (busy === 'confirm' || action.current && busy !== 'review') return;
    epoch.current++; offer.current = undefined; setReview(undefined); setOpen(false);
    // Pending review responses are ignored; Cancel never sends a confirmation.
    if (!action.current) void refresh();
  }
  async function perform(confirm: boolean) {
    if (action.current) return;
    const chosen = offer.current;
    if (confirm && (!chosen || performance.now() >= chosen.expiresAt)) { setRemaining(0); return; }
    action.current = true;
    const version = ++epoch.current;
    statusEpoch.current++; setLoading(false); setBusy(confirm ? 'confirm' : 'review'); setError('');
    if (!confirm) { offer.current = undefined; setReview(undefined); setOpen(true); }
    const started = performance.now();
    try {
      if (confirm && chosen) {
        const next = await request<Status>('/confirm', { token: chosen.token, confirm: true });
        if (alive.current && version === epoch.current) {
          setStatus(next); offer.current = undefined; setReview(undefined); setOpen(false);
        }
      } else {
        const next = await request<Review>('/review', {});
        if (alive.current && version === epoch.current) {
          if (!Number.isFinite(next.observedAt) || !Number.isFinite(next.lifetimeMs) || next.lifetimeMs <= 0 || !next.token)
            throw new Error('Review freshness is unavailable. Reopen the review after the Supervisor is updated.');
          // Start before the request: network delay cannot extend the server's lifetime.
          const nextOffer = { ...next, expiresAt: started + next.lifetimeMs };
          offer.current = nextOffer; setReview(nextOffer);
          setRemaining(Math.max(0, Math.ceil((nextOffer.expiresAt - performance.now()) / 1000)));
        }
      }
    } catch (reason) {
      if (alive.current && version === epoch.current) {
        setStatus(undefined); offer.current = undefined; setReview(undefined);
        setError(reason instanceof Error ? reason.message : 'Clock review failed. Review the current time again.');
      }
    } finally {
      action.current = false;
      if (alive.current) { setBusy(null); await refresh(); }
    }
  }
  const expired = !!review && remaining === 0;
  const sampledTime = status?.eligibilityTime;
  const confirmedTime = status?.confirmationRequired === false && !status.fault
    && typeof sampledTime === 'number' && Number.isSafeInteger(sampledTime) && sampledTime >= 0
    && Number.isFinite(new Date(sampledTime).getTime()) ? new Date(sampledTime) : null;
  return <div className="mb-4 min-w-0 rounded-lg bg-panel p-3 text-sm text-muted [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-[min(100%,20rem)] flex-1" role="status">
        <p>{!status ? loading ? 'Checking clock status…' : 'Clock status is unknown or unavailable.' :
          status.confirmationRequired ? 'Confirm the clock on this computer before Restore expiry checks or automatic permanent deletion. Content is retained while time is unconfirmed.' :
            confirmedTime ? 'Clock confirmed for this zeroOS session. The Supervisor rechecks time before expiry decisions.' :
              'Clock status is unknown or unavailable.'}</p>
        {confirmedTime ? <>
          <p className="mt-1">Supervisor time: {confirmedTime.toLocaleString(undefined, { timeZoneName: 'long' })}</p>
          <p>Used for expiry checks. Updates automatically while this view is open.</p>
        </> : null}
        {status ? <p className="mt-1">{status.confirmationRequired || status.fault
          ? 'Recovery expiry decisions and automatic purge are paused while time authority is unconfirmed or faulted.'
          : confirmedTime && status.maintenanceFault
            ? 'Time is confirmed; purge maintenance reports a fault.'
            : confirmedTime
              ? 'Clock authority is available for expiry checks and scheduled purge; the Supervisor applies its other maintenance gates.'
              : 'Recovery expiry and purge availability are unknown.'}</p> : null}
        {status?.fault ? <p className="mt-1">{status.fault}</p> : null}
        {status?.maintenanceFault ? <p className="mt-1">{status.maintenanceFault}</p> : null}
      </div>
      <div className="flex max-w-full flex-wrap gap-2">
        <Button size="sm" variant="outline" className="h-auto min-h-9 whitespace-normal py-2" disabled={!!busy} onClick={() => void perform(false)}>Review current time</Button>
      </div>
    </div>
    {error && !open ? <p role="alert" className="mt-2 text-fail">{error}</p> : null}
    <Dialog open={open} onOpenChange={value => { if (!value) cancel(); }}>
      <DialogContent className="w-[min(92vw,520px)] break-words [overflow-wrap:anywhere] [&>button]:hidden [&_button]:h-auto [&_button]:min-h-11 [&_button]:whitespace-normal [&_button]:py-2">
        <DialogTitle>Review the clock</DialogTitle>
        <DialogDescription>Confirm only after checking this date and time. This can allow overdue Projects and chats to be permanently deleted.</DialogDescription>
        {busy === 'review' ? <p role="status">Loading current time from the Supervisor…</p> : null}
        {review ? <>
          <p className="mt-3 font-medium">{new Date(review.observedAt).toLocaleString(undefined, { timeZoneName: 'long' })}</p>
          <p className="text-xs text-muted">UTC: {new Date(review.observedAt).toISOString()}</p>
          <p className="mt-3 text-sm">{review.warning}</p>
          <p role="status" className="mt-3 text-sm">{expired ? 'This review has expired. Review the current time again.' : `Review expires in ${remaining} seconds. The Supervisor checks freshness again on confirmation.`}</p>
        </> : null}
        {error ? <p role="alert" className="mt-3 text-sm text-fail">{error}</p> : null}
        <p className="mt-4 text-sm text-muted">When requested, switch from this browser to the native zeroOS app, authenticate, then choose Apply there. Scheduled expiry cleanup then continues automatically.</p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
          <Button className="shrink-0" variant="secondary" disabled={busy === 'confirm'} onClick={cancel}>Cancel</Button>
          {review && !expired ? <Button disabled={!!busy} onClick={() => void perform(true)}>{busy === 'confirm' ? 'Processing…' : 'Confirm this time and allow overdue purge'}</Button>
            : <Button disabled={!!busy} onClick={() => void perform(false)}>Review time again</Button>}
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}
