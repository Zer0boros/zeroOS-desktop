const INPUT_MIN_PX = 36;
const CONTROL_ROW_PX = 40;

function composerMaxPx() {
  if (typeof window === 'undefined') return 352;
  const h = window.visualViewport?.height ?? window.innerHeight;
  const cap = h < 430 ? 128 : h < 560 ? 200 : 352;
  return Math.min(h * 0.34, cap);
}

/** Existing Studio input sizing, shared without its draft, attachment or request owners. */
export function layoutComposerInput(el: HTMLTextAreaElement, hasAttachments = false, attachmentHeight = 0): boolean {
  // Fixed zero height prevents the previous grid height feeding back into scrollHeight.
  const explicitExpansion = hasAttachments || el.value.includes('\n') || el.value.length > 64;
  const maxInputH = Math.max(INPUT_MIN_PX, composerMaxPx() - attachmentHeight - CONTROL_ROW_PX - 12);
  el.style.height = '0px';
  el.style.overflowY = 'hidden';
  // Probe the collapsed column even when the input spans the expanded row.
  let wrapped = false;
  const grid = el.parentElement;
  if (window.innerWidth < 640 && el.value && grid?.clientWidth) {
    const controlsWidth = Array.from(grid.children).reduce(
      (width, child) => width + (child === el ? 0 : (child as HTMLElement).offsetWidth), 0,
    );
    const previousWidth = el.style.width;
    el.style.width = `${Math.max(1, grid.clientWidth - controlsWidth)}px`;
    wrapped = el.scrollHeight > INPUT_MIN_PX + 1;
    el.style.width = previousWidth;
  }
  const contentH = Math.max(el.scrollHeight, INPUT_MIN_PX);
  const targetH = explicitExpansion || wrapped ? Math.min(contentH, maxInputH) : INPUT_MIN_PX;
  el.style.height = `${targetH}px`;
  el.style.overflowY = contentH > targetH + 1 ? 'auto' : 'hidden';
  return wrapped;
}
