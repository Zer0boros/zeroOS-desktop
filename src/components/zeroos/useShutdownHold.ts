import { useLayoutEffect, useMemo, useState } from 'react';
import type { ButtonHTMLAttributes } from 'react';

const HOLD_MS = 720;
type Pointer = { pointerId: number; isPrimary?: boolean; button?: number };
type Key = { key: string; repeat?: boolean; preventDefault(): void };

/** Local input admission only. The caller owns eligibility and the real action. */
export function createShutdownHold(options: {
  confirm(): void;
  eligible(): boolean;
  holding(value: boolean): void;
}) {
  let owner: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    owner = null;
    options.holding(false);
  };
  const begin = (id: string) => {
    if (disposed || owner !== null || !options.eligible()) return;
    owner = id;
    options.holding(true);
    timer = setTimeout(() => {
      timer = undefined;
      options.holding(false);
      // Keep ownership until release; repeated events cannot admit another action.
      if (!disposed && owner === id && options.eligible()) options.confirm();
    }, HOLD_MS);
  };
  return {
    cancel,
    dispose() { disposed = true; cancel(); },
    pointerDown(event: Pointer) {
      if (event.isPrimary === false || event.button !== 0) return;
      begin(`pointer:${event.pointerId}`);
    },
    pointerMove(event: { pointerId: number; clientX: number; clientY: number; currentTarget: { getBoundingClientRect(): { left: number; right: number; top: number; bottom: number } } }) {
      if (owner !== `pointer:${event.pointerId}`) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) cancel();
    },
    pointerEnd(event: Pointer) { if (owner === `pointer:${event.pointerId}`) cancel(); },
    keyDown(event: Key) {
      if (event.key === 'Escape') { cancel(); return; }
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      if (!event.repeat) begin(`key:${event.key}`);
    },
    keyUp(event: Key) {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      if (owner === `key:${event.key}`) cancel();
    },
    click(event: { preventDefault(): void }) { event.preventDefault(); },
  };
}

export function useShutdownHold(eligible: boolean, confirm: () => void) {
  const [holding, setHolding] = useState(false);
  const hold = useMemo(() => createShutdownHold({ confirm, eligible: () => eligible, holding: setHolding }), [eligible, confirm]);
  useLayoutEffect(() => {
    window.addEventListener('blur', hold.cancel);
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') hold.cancel(); };
    window.addEventListener('keydown', escape);
    window.addEventListener('pointerup', hold.pointerEnd);
    window.addEventListener('pointercancel', hold.pointerEnd);
    return () => {
      window.removeEventListener('blur', hold.cancel);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('pointerup', hold.pointerEnd);
      window.removeEventListener('pointercancel', hold.pointerEnd);
      hold.cancel();
    };
  }, [hold]);
  const props: ButtonHTMLAttributes<HTMLButtonElement> & { 'data-holding': boolean } = {
    'data-holding': holding && eligible,
    'aria-label': 'Hold to shut down',
    title: 'Hold for 720 ms to shut down (Space or Enter on keyboard)',
    onPointerDown: hold.pointerDown,
    onPointerMove: hold.pointerMove,
    onPointerUp: hold.pointerEnd,
    onPointerCancel: hold.pointerEnd,
    onPointerLeave: hold.pointerEnd,
    onLostPointerCapture: hold.pointerEnd,
    onBlur: hold.cancel,
    onKeyDown: hold.keyDown,
    onKeyUp: hold.keyUp,
    onClick: hold.click,
  };
  return props;
}
