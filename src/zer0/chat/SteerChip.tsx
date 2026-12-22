import {
  steerChipLabel,
  steerChipChangeable,
  truncateSteerText,
  type PendingDeliveryObs,
} from './needsYouSteer';
import {NEEDS_YOU_COPY} from './needsYouCopy';

/** B8 prediction chip: prefer pendingDelivery.chip; Change hidden for steer_now / !changeable. */
export function SteerChip({
  pending,
  busy = false,
  error = '',
  onChange,
  onCancel,
}: {
  pending: PendingDeliveryObs | null | undefined;
  busy?: boolean;
  error?: string;
  onChange: () => void | Promise<void>;
  onCancel: () => void | Promise<void>;
}) {
  if (!pending || typeof pending !== 'object' || !pending.id) return null;
  const chip = steerChipLabel(pending);
  const changeable = steerChipChangeable(pending);
  const text = truncateSteerText(pending.text ?? '');
  return (
    <div className="zer0-steer-chip" role="status" aria-label={chip}>
      <span className="zer0-chip zer0-steer-chip-label">{chip}</span>
      {text ? <span className="zer0-steer-chip-text">{text}</span> : null}
      {changeable ? (
        <button type="button" className="zer0-path-action" disabled={busy} onClick={() => void onChange()}>
          {NEEDS_YOU_COPY.change}
        </button>
      ) : null}
      <button type="button" className="zer0-path-action" disabled={busy} onClick={() => void onCancel()}>
        {NEEDS_YOU_COPY.cancel}
      </button>
      {error ? (
        <p className="zer0-read-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
