import { useEffect, useRef, useState } from 'react';
import { LIVE_TYPING, LIVE_TYPING_EMPTY, stepLiveTyping, type LiveTypingState } from '../../../lib/zeroos/liveTypingPacer';

/** web-stream-1121: the live reply's text as typed by the pacer (liveTypingPacer.ts). `target` is the server's text so
 *  far (null: nothing to show, or withdrawn); `flush` shows all of it at once (Stop). An interval of 0 shows the target
 *  as-is. Ticks run only when pacing is enabled and the shown text is behind the target. */
export function usePacedText(target: string | null, flush: boolean,
  intervalMs: number = LIVE_TYPING.revealIntervalMs, requestId?: string): string {
  const state = useRef<{ requestId?: string; value: LiveTypingState }>({ requestId, value: LIVE_TYPING_EMPTY });
  const latest = useRef({ requestId, target });
  latest.current = { requestId, target };
  const [shown, setShown] = useState({ requestId, text: '' });
  useEffect(() => {
    if (state.current.requestId !== requestId) state.current = { requestId, value: LIVE_TYPING_EMPTY };
    const apply = (next: LiveTypingState) => {
      if (next !== state.current.value) {
        state.current.value = next;
        setShown({ requestId, text: next.shown });
      }
    };
    if (target === null || flush || intervalMs <= 0) {
      apply(stepLiveTyping(state.current.value, target, 0, true));
      return;
    }
    if (state.current.value.shown === target) return;
    let last = performance.now();
    const id = setInterval(() => {
      if (latest.current.requestId !== requestId) { clearInterval(id); return; }
      const now = performance.now();
      apply(stepLiveTyping(state.current.value, latest.current.target, (now - last) / 1000));
      last = now;
      if (state.current.value.shown === latest.current.target) clearInterval(id);
    }, intervalMs);
    return () => clearInterval(id);
  }, [target, flush, intervalMs, requestId]);
  if (intervalMs <= 0) return target ?? '';
  // The selected conversation can change before the pacer's passive effect runs.
  return shown.requestId === requestId && target?.startsWith(shown.text) ? shown.text : '';
}
