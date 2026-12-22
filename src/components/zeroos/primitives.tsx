"use client";

import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import type { Lifecycle } from "@/lib/zeroos/types";

export function StatusDot({ life, className }: { life: Lifecycle; className?: string }) {
  const color =
    life === "ready"
      ? "bg-ready"
      : life === "active"
        ? "bg-active"
        : life === "starting" || life === "stopping"
          ? "bg-warn"
          : life === "recovery"
            ? "bg-recovery"
            : life === "startup_failed"
              ? "bg-fail"
              : "bg-subtle";
  return (
    <span
      className={cn(
        "inline-block size-1.5 rounded-full",
        color,
        (life === "starting" || life === "active" || life === "recovery") && "animate-[pulse-dot_1.4s_ease-in-out_infinite]",
        className,
      )}
    />
  );
}

/** The standard page frame (as on Users & Access): the scrolling area and its centered content column.
 *  t2062u: Network uses the same frame, so Simple and Advanced both get the standard content width. */
export const STANDARD_PAGE_OUTER="h-full min-w-0 overflow-x-hidden overflow-y-auto px-3.5 pt-5 pb-14 sm:px-[30px] sm:pt-[30px] sm:pb-[60px]";
export const STANDARD_PAGE_INNER="mx-auto max-w-[1240px]";

export function PageHeader({
  kicker,
  title,
  hint,
  actions,
}: {
  kicker?: string;
  title: string;
  hint?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        {kicker ? (
          <p className="mb-1 text-[11px] font-medium tracking-[0.16em] text-subtle uppercase">{kicker}</p>
        ) : null}
        <h1 className="text-2xl font-semibold tracking-tight md:text-[28px]">{title}</h1>
        {hint ? <p className="mt-1 max-w-xl text-sm text-muted">{hint}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function Panel({
  children,
  className,
  padded = true,
  presentation = "static-panel",
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
  presentation?: "static-panel" | "control-group";
}) {
  return (
    <div
      className={cn(
        "zero-panel rounded-xl bg-elevated",
        `zero-${presentation}`,
        padded && "p-5 sm:p-6",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Meta({ children }: { children: ReactNode }) {
  return <p className="text-[11px] font-medium tracking-[0.14em] text-subtle uppercase">{children}</p>;
}

export function Row({
  label,
  value,
  tone,
}: {
  label: string;
  value: ReactNode;
  tone?: "ready" | "fail" | "warn" | "muted";
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-border py-2.5 last:border-0">
      <span className="text-sm text-fg">{label}</span>
      <span
        className={cn(
          "text-sm",
          tone === "ready" && "text-ready",
          tone === "fail" && "text-fail",
          tone === "warn" && "text-warn",
          (!tone || tone === "muted") && "text-muted",
        )}
      >
        {value}
      </span>
    </div>
  );
}

/** Decorative measurement only; selection, keyboard and navigation stay with callers. */
export function SelectionLens({ selector, priority }: { selector: string; priority?: string }) {
  const lens = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = lens.current;
    const host = element?.parentElement;
    if (!element || !host) return;
    let frame = 0;
    let sweepTimer: ReturnType<typeof setTimeout> | undefined;
    let previous: Element | null = null;
    let observed: Element | null = null;
    const measure = () => {
      const target = (priority && host.querySelector<HTMLElement>(priority)) || host.querySelector<HTMLElement>(selector);
      if (observed !== target) {
        if (observed) resize?.unobserve(observed);
        if (target) resize?.observe(target);
        observed = target;
      }
      const box = target?.getBoundingClientRect();
      const bounds = host.getBoundingClientRect();
      const placement = box ? selectionLensPlacement(bounds, box, host.scrollLeft, host.scrollTop) : null;
      if (!placement) { element.dataset.visible = 'false'; previous = null; return; }
      element.style.width = `${placement.width}px`;
      element.style.height = `${placement.height}px`;
      element.style.transform = `translate(${placement.x}px, ${placement.y}px)`;
      element.dataset.visible = 'true';
      if (target !== previous) {
        element.dataset.sweep = 'false';
        // Restart only the sheen; the position transition continues from its current value.
        void element.offsetWidth;
        element.dataset.sweep = 'true';
        if (sweepTimer) clearTimeout(sweepTimer);
        sweepTimer = setTimeout(() => { element.dataset.sweep = 'false'; }, 540);
        previous = target;
      }
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resize?.observe(host);
    const changes = new MutationObserver(records => {
      if (records.some(record => record.target !== element)) schedule();
    });
    changes.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'data-state', 'data-lens-priority', 'style', 'hidden', 'aria-current', 'open'] });
    host.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    measure();
    return () => { cancelAnimationFrame(frame); if (sweepTimer) clearTimeout(sweepTimer); changes.disconnect(); resize?.disconnect(); host.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); };
  }, [selector, priority]);
  return <span ref={lens} className="zero-selection-lens" aria-hidden="true" />;
}

type LensRect = { top: number; left: number; right: number; bottom: number; width: number; height: number };
export function selectionLensPlacement(host: LensRect, target: LensRect, scrollLeft = 0, scrollTop = 0) {
  if (target.width <= 0 || target.height <= 0 || target.bottom <= host.top || target.top >= host.bottom || target.right <= host.left || target.left >= host.right) return null;
  // The scroll host clips the lens, preserving the visible fragment without changing row geometry.
  return { x: target.left - host.left + scrollLeft, y: target.top - host.top + scrollTop, width: target.width, height: target.height };
}

export function startupStageLabel(state: string, detail: string) {
  switch (state) {
    case "ready": return "Done";
    case "running": return "Working…";
    case "optional": return /Knowledge degraded/i.test(detail) ? "Degraded" : "Not yet";
    case "waiting": return "Waiting";
    case "failed": return "Failed";
    default: return "Queued";
  }
}

/** Retain only inert artwork, never the outgoing component's actions or effects. */
type ReadyArtwork = { lifecycle: string; bootStages: Array<{ name: string; state: string; message?: string }> };
export function retainReadyArtwork(root: HTMLElement, ready: boolean, status: ReadyArtwork | null) {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (!status || (status.lifecycle !== 'ready' && status.lifecycle !== 'active') || !ready || root.dataset.bootPhase !== 'starting' || motion.matches) return;
  const snapshot = root.cloneNode(true) as HTMLElement;
  snapshot.classList.add('zero-ready-exit');
  snapshot.setAttribute('aria-hidden', 'true');
  snapshot.inert = true;
  // Retained SVG paint servers need local references, without duplicating live IDs.
  const paintIds = new Map<string, string>();
  snapshot.querySelectorAll('[id]').forEach(node => {
    const oldId = node.id;
    node.id = `zero-ready-${oldId}`;
    paintIds.set(`url(#${oldId})`, `url(#${node.id})`);
  });
  snapshot.querySelectorAll('[fill]').forEach(node => {
    const paint = paintIds.get(node.getAttribute('fill') ?? '');
    if (paint) node.setAttribute('fill', paint);
  });
  snapshot.querySelectorAll('button, input, select, textarea, a').forEach(node => node.remove());
  const heading = snapshot.querySelector('[data-boot-heading]');
  if (heading) { heading.textContent = 'zeroOS READY'; heading.classList.remove('bg-warn/15', 'text-warn'); heading.classList.add('text-ready'); }
  const count = snapshot.querySelector('[data-boot-ready-count]');
  const stages = new Map(status.bootStages.map(stage => [stage.name, stage]));
  const displayedRows = snapshot.querySelectorAll<HTMLElement>('.zero-stage-row');
  let readyCount = 0;
  displayedRows.forEach(row => {
    const stage = stages.get(row.dataset.stageName ?? '');
    if (!stage) return;
    if (stage.state === 'ready') readyCount++;
    const detail = row.querySelector('[data-stage-detail]');
    const message = stage.message ?? row.dataset.stageHint ?? 'Waiting';
    if (detail) detail.textContent = message;
    const label = row.querySelector('[data-stage-label]');
    if (label) label.textContent = startupStageLabel(stage.state, message);
    const icon = row.querySelector<HTMLElement>('.zero-stage-icon');
    if (icon) {
      icon.className = `zero-stage-icon flex items-center justify-center rounded-full ${stage.state === 'ready' ? 'bg-ready/15 text-ready' : stage.state === 'failed' ? 'bg-danger/15 text-danger' : stage.state === 'waiting' ? 'bg-warn/15 text-warn' : stage.state === 'pending' ? 'bg-panel text-subtle' : 'bg-panel text-accent'}`;
      // Static decorative markup only, never interpolated provider/owner content.
      icon.innerHTML = stage.state === 'ready' ? '<svg viewBox="0 0 24 24" class="size-3.5" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m20 6-11 11-5-5"/></svg>' : '<span class="size-1.5 rounded-full bg-current"></span>';
    }
  });
  if (count) count.textContent = `${readyCount} of ${displayedRows.length} ready`;
  // Authoritative READY has already arrived. No stage/authority data is written here.
  snapshot.querySelectorAll('[data-boot-current-detail]').forEach(node => node.remove());
  snapshot.querySelectorAll('.zero-stage-current').forEach(node => node.classList.remove('zero-stage-current'));
  snapshot.querySelectorAll('.zero-stage-working').forEach(node => node.classList.remove('zero-stage-working'));
  snapshot.querySelectorAll('.zero-lifecycle-progress > *').forEach(node => (node as HTMLElement).style.transform = 'translateX(0)');
  document.body.appendChild(snapshot);
  let removed = false;
  const interruption = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
    if (document.querySelector('.zero-shutdown-entry')) remove();
  });
  const reduced = () => { if (motion.matches) remove(); };
  const remove = () => {
    if (removed) return;
    removed = true;
    clearTimeout(timeout);
    snapshot.remove(); interruption?.disconnect();
    motion.removeEventListener?.('change', reduced);
    window.removeEventListener('zero-ceremony-enter', remove);
  };
  interruption?.observe(document.body, { childList: true, subtree: true });
  motion.addEventListener?.('change', reduced);
  window.addEventListener('zero-ceremony-enter', remove, { once: true });
  const timeout = setTimeout(remove, 560);
  return remove;
}

export function useReadyArtworkExit(root: RefObject<HTMLDivElement | null>, ready: () => boolean, status: RefObject<ReadyArtwork | null>) {
  useLayoutEffect(() => {
    const element = root.current;
    window.dispatchEvent(new Event('zero-ceremony-enter'));
    // Read the latest display data at teardown, not the mount-time status.
    const finalStatus = () => status.current;
    return () => { if (element) retainReadyArtwork(element, ready(), finalStatus()); };
  }, [root, ready, status]);
}
