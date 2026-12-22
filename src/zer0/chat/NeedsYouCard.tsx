import {useState} from 'react';
import {
  shouldShowNeedsYouCard,
  needsYouBody,
  needsYouOptions,
  type TaskObs,
} from './needsYouSteer';
import {NEEDS_YOU_COPY} from './needsYouCopy';

export type NeedsYouOption = {id: string; label: string};

/**
 * B8 Needs-you card. Prefer server reason/options; confirm once before resume.
 * One in-app confirm: "Continue with this choice?"
 */
export function NeedsYouCard({
  task,
  busy = false,
  error = '',
  confirmWith,
  onRequestConfirm,
  onCancelConfirm,
  onPick,
}: {
  task: TaskObs | null | undefined;
  busy?: boolean;
  error?: string;
  /** Controlled confirm (tests); when omitted the card owns confirm state. */
  confirmWith?: NeedsYouOption | null;
  onRequestConfirm?: (option: NeedsYouOption) => void;
  onCancelConfirm?: () => void;
  onPick: (option: NeedsYouOption) => void | Promise<void>;
}) {
  const [localConfirm, setLocalConfirm] = useState<NeedsYouOption | null>(null);
  if (!shouldShowNeedsYouCard(task)) return null;
  const controlled = confirmWith !== undefined;
  const pending = controlled ? confirmWith ?? null : localConfirm;
  const request = (o: NeedsYouOption) => {
    if (controlled) onRequestConfirm?.(o);
    else setLocalConfirm(o);
  };
  const cancel = () => {
    if (controlled) onCancelConfirm?.();
    else setLocalConfirm(null);
  };
  const body = needsYouBody(task);
  const options = needsYouOptions(task);
  return (
    <section className="zer0-needs-you-card" aria-label={NEEDS_YOU_COPY.title} role="region">
      <h3>{NEEDS_YOU_COPY.title}</h3>
      <p>{body}</p>
      {pending ? (
        <div className="zer0-needs-you-confirm" role="group" aria-label={NEEDS_YOU_COPY.confirm}>
          <p>{NEEDS_YOU_COPY.confirm}</p>
          <p className="zer0-source-caption">{pending.label}</p>
          <button
            type="button"
            className="zer0-principal"
            disabled={busy}
            onClick={() => void onPick(pending)}
          >
            Continue
          </button>
          <button type="button" disabled={busy} onClick={cancel}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="zer0-needs-you-options" role="group" aria-label={NEEDS_YOU_COPY.title}>
          {options.map(o => (
            <button key={o.id} type="button" className="zer0-chip" disabled={busy} onClick={() => request(o)}>
              {o.label}
            </button>
          ))}
        </div>
      )}
      {error ? (
        <p className="zer0-read-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
