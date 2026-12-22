/**
 * fix-b69188 (5), the Owner's choice (b): while a reply is running, Send holds the composer's message and sends it as
 * soon as that reply ends (finished, stopped, timed out or failed). One waiting message at a time; the composer
 * keeps the text, so edits made before then are what goes out, and a cleared composer sends nothing. The hold is
 * bound to the chat it was made in: if the composer shows another chat when the reply ends, nothing is sent and the
 * draft stays where it was typed. Poll errors do not end a reply (it stays owned), so the hold simply keeps waiting.
 * A send the client refuses right after the end (e.g. the reply's save still settling) is retried a few times; a
 * send that was accepted is never repeated.
 */
export type HeldSendOutcome = boolean | 'empty';
export function createHeldSend(options: { retryMs?: number; retries?: number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (timer: unknown) => void } = {}) {
  const retryMs = options.retryMs ?? 250, retries = options.retries ?? 12;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms)), clearTimer = options.clearTimer ?? (timer => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let held: string | null = null, attempts = 0, firing = false, timer: unknown;
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  const drop = () => { if (timer !== undefined) { clearTimer(timer); timer = undefined; } if (held !== null) { held = null; attempts = 0; emit(); } };
  type Now = () => { running: boolean; key: string; send: () => HeldSendOutcome | Promise<HeldSendOutcome> };
  async function settle(now: Now) {
    if (held === null || firing) return;
    const { running, key, send } = now();
    if (running) return;
    if (key !== held) { drop(); return; }
    firing = true;
    let outcome: HeldSendOutcome;
    try { outcome = await send(); } catch { outcome = false; }
    finally { firing = false; }
    if (outcome !== false || ++attempts > retries) { drop(); return; }
    if (timer !== undefined) clearTimer(timer);
    timer = setTimer(() => { timer = undefined; void settle(now); }, retryMs);
  }
  return {
    /** Holds the message typed in `key` (one at a time; a second press while one waits changes nothing). */
    hold(key: string) { if (held !== null) return held === key; held = key; attempts = 0; emit(); return true; },
    held: () => held,
    drop,
    /** Call whenever the running state or the composer's chat changes; it sends once the reply has ended. */
    settle,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
