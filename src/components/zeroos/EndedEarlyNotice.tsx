import { endedEarlyLine } from '../../lib/zeroos/product05ChatState';

/** server-fix-1120 (b): the line under a web reply that ended early and kept its typed part (Stop, time-out, stall,
 *  restart). The same approved lines as the phone page; the kind comes from the canonical message (derived from the
 *  reply id by the server), never from the browser. */
export function EndedEarlyNotice({ message }: { message: { role?: unknown; endedEarly?: unknown } }) {
  const line = endedEarlyLine(message);
  return line ? <p data-transcript-noncontent="" data-reply-ended-early={String(message.endedEarly)} className="mt-1.5 text-xs text-muted">{line}</p> : null;
}
