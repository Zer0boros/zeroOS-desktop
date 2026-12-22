import {useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref} from "react";
import {createPortal} from "react-dom";
import {Info} from "lucide-react";

/** Runtime help opens on pointer hover, keyboard focus or a tap. The visible tip floats above settings scroll containers. */
export type InfoTipEvent = "enter" | "leave" | "press" | "focus" | "blur" | "escape" | "click";
export const INFO_TIP_HOVER_DELAY_MS = 300;

type Timers = {set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void};
const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Hover opens after INFO_TIP_HOVER_DELAY_MS; keyboard focus opens at once; mouse-leave, blur and Escape close at once;
 *  a click or tap toggles. A pointer press is followed by focus and click, so focus from a press is left to the click. */
export function createInfoTipController(onChange: (open: boolean) => void, timers: Timers = realTimers) {
  let open = false, pressing = false, pending: unknown;
  const cancel = () => { if (pending !== undefined) { timers.clear(pending); pending = undefined; } };
  const apply = (next: boolean) => { cancel(); if (open !== next) { open = next; onChange(next); } };
  const handle = (event: InfoTipEvent) => {
    switch (event) {
      case "enter":
        if (!open && pending === undefined) pending = timers.set(() => { pending = undefined; apply(true); }, INFO_TIP_HOVER_DELAY_MS);
        return;
      case "press": pressing = true; return;
      case "focus": if (!pressing) apply(true); return;
      case "click": pressing = false; apply(!open); return;
      case "blur": pressing = false; apply(false); return;
      case "leave": case "escape": apply(false); return;
    }
  };
  return {handle, dispose: cancel, isOpen: () => open};
}

const TIP_GAP = 4;
const VIEWPORT_INSET = 8;
type TipViewport = {left: number; top: number; width: number; height: number};

export function positionInfoTip(
  button: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  tip: Pick<DOMRect, "width" | "height">,
  viewport: TipViewport,
) {
  const right = viewport.left + viewport.width;
  const bottom = viewport.top + viewport.height;
  const below = button.bottom + TIP_GAP;
  const above = button.top - TIP_GAP - tip.height;
  const fitsBelow = below + tip.height <= bottom - VIEWPORT_INSET;
  const roomAbove = button.top - viewport.top;
  const roomBelow = bottom - button.bottom;
  const preferredTop = fitsBelow || roomBelow >= roomAbove ? below : above;
  const horizontalCenter = (button.left + button.right - tip.width) / 2;

  return {
    left: Math.max(viewport.left + VIEWPORT_INSET, Math.min(horizontalCenter, right - VIEWPORT_INSET - tip.width)),
    top: Math.max(viewport.top + VIEWPORT_INSET, Math.min(preferredTop, bottom - VIEWPORT_INSET - tip.height)),
  };
}

export function InfoTipView({id, label, text, open, onEvent, buttonRef, tipRef}: {
  id: string; label: string; text: string; open: boolean; onEvent: (event: InfoTipEvent) => void;
  buttonRef?: Ref<HTMLButtonElement>; tipRef?: Ref<HTMLSpanElement>;
}) {
  const tip = <span role="tooltip" id={id} hidden={!open} ref={tipRef}
    style={{visibility:"hidden"}}
    className="pointer-events-none fixed z-50 w-max overflow-y-auto break-words rounded-sm border border-border bg-elevated px-2.5 py-1.5 text-xs font-normal text-fg shadow-soft">
    {text}
  </span>;
  return <span className="inline-flex align-middle" data-info-tip="">
    <button type="button" aria-label={`About ${label}`} aria-describedby={id} ref={buttonRef}
      className="inline-flex size-6 items-center justify-center rounded-full text-muted hover:text-fg focus-visible:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      onMouseEnter={() => onEvent("enter")} onMouseLeave={() => onEvent("leave")} onMouseDown={() => onEvent("press")}
      onFocus={() => onEvent("focus")} onBlur={() => onEvent("blur")} onClick={() => onEvent("click")}
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => { if (event.key === "Escape") onEvent("escape"); }}>
      <Info className="size-4" aria-hidden="true" />
    </button>
    {open && typeof document !== "undefined" ? createPortal(tip, document.body) : tip}
  </span>;
}

export function InfoTip({label, text}: {label: string; text: string}) {
  const id = `info-tip-${useId().replace(/:/g, "")}`;
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const controller = useRef<ReturnType<typeof createInfoTipController>>(null);
  controller.current ??= createInfoTipController(setOpen);
  useEffect(() => () => controller.current?.dispose(), []);
  useLayoutEffect(() => {
    const button = buttonRef.current, tip = tipRef.current;
    if (!open || !button || !tip) return;
    const visibleViewport = window.visualViewport;
    const position = () => {
      const viewport = {
        left: visibleViewport?.offsetLeft ?? 0,
        top: visibleViewport?.offsetTop ?? 0,
        width: visibleViewport?.width ?? document.documentElement.clientWidth,
        height: visibleViewport?.height ?? document.documentElement.clientHeight,
      };
      tip.style.maxWidth = `min(24rem, ${Math.max(0, viewport.width - 2 * VIEWPORT_INSET)}px)`;
      tip.style.maxHeight = `${Math.max(0, viewport.height - 2 * VIEWPORT_INSET)}px`;
      const anchor = button.getBoundingClientRect();
      const {left, top} = positionInfoTip(anchor, tip.getBoundingClientRect(), viewport);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
      tip.style.visibility = anchor.top >= viewport.top + viewport.height || anchor.bottom <= viewport.top
        ? "hidden" : "visible";
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    visibleViewport?.addEventListener("resize", position);
    visibleViewport?.addEventListener("scroll", position);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      visibleViewport?.removeEventListener("resize", position);
      visibleViewport?.removeEventListener("scroll", position);
    };
  }, [open, text]);
  useEffect(() => {
    // Escape also hides a tip opened by hover while focus is elsewhere.
    if (!open || typeof document === "undefined") return;
    const close = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") controller.current?.handle("escape"); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);
  return <InfoTipView id={id} label={label} text={text} open={open} buttonRef={buttonRef} tipRef={tipRef}
    onEvent={event => controller.current?.handle(event)} />;
}
